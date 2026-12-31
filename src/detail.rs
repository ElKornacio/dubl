// Local second pass. The base 37-byte index stays unchanged. Decode a rolling
// stereo neighbourhood on demand and reuse each row of cosine scores.
use super::playback::{player_data, player_open, player_read, player_seek};
use std::{cell::RefCell, collections::VecDeque};

const HOP: usize = 320; // 40 ms at 8 kHz
const WINDOW: usize = 125;
const WIDTH: usize = 401; // +/- eight seconds
const PAD: usize = 13; // extra lags for +/- 10% drift across five seconds
const STRIDE: usize = WIDTH + 2 * PAD;
const SMALL: usize = 444;
const LARGE: usize = 888;

struct Spectrum {
    n: usize,
    window: Vec<f32>,
    twiddle: Vec<(f32, f32)>,
    x: Vec<(f32, f32)>,
    log: Vec<f32>,
}
impl Spectrum {
    fn new(n: usize) -> Self {
        let angle = std::f32::consts::TAU;
        Self {
            n,
            window: (0..n)
                .map(|i| 0.5 - 0.5 * (angle * i as f32 / (n - 1) as f32).cos())
                .collect(),
            twiddle: (0..n / 2)
                .map(|i| {
                    let (s, c) = (-angle * i as f32 / n as f32).sin_cos();
                    (c, s)
                })
                .collect(),
            x: vec![(0., 0.); n],
            log: vec![0.; n * 111 / 256 + 12],
        }
    }
    fn peaks(&mut self, pcm: &[f32], floor: &mut [f32], first: bool, dst: &mut [f32], gain: f32) {
        let n = self.n;
        for (i, &sample) in pcm[..n].iter().enumerate() {
            self.x[i.reverse_bits() >> (usize::BITS - n.ilog2())] = (sample * self.window[i], 0.);
        }
        let mut half = 1;
        while half < n {
            for block in self.x.chunks_exact_mut(half * 2) {
                let (l, r) = block.split_at_mut(half);
                for (i, (a, b)) in l.iter_mut().zip(r).enumerate() {
                    let (c, s) = self.twiddle[i * (n / 2 / half)];
                    let (u, v) = (b.0 * c - b.1 * s, b.0 * s + b.1 * c);
                    *b = (a.0 - u, a.1 - v);
                    a.0 += u;
                    a.1 += v;
                }
            }
            half *= 2;
        }
        let len = floor.len();
        let log = &mut self.log;
        for (i, &(a, b)) in self.x[n / 256..7 * n / 16].iter().enumerate() {
            log[i + 6] = ((a * a + b * b).sqrt() + 1e-5).ln();
        }
        // Reflected boundaries, as in the offline 13-bin uniform filter.
        for i in 0..6 {
            log[5 - i] = log[6 + i];
            log[len + 6 + i] = log[len + 5 - i];
        }
        let mut sum = log[..12].iter().sum::<f32>();
        let mut power = 0.;
        for i in 0..len {
            sum += log[i + 12];
            let peak = (log[6 + i] - sum / 13. - 0.4).max(0.);
            sum -= log[i];
            floor[i] = if first {
                peak
            } else {
                0.95 * floor[i] + 0.05 * peak
            };
            let value = peak - floor[i];
            log[i] = value;
            power += value * value;
        }
        let scale = gain / power.sqrt().max(1e-7);
        for (slot, value) in dst.iter_mut().zip(log.iter()) {
            *slot += value * scale;
        }
    }
}

struct Stream {
    stereo: bool,
    phase: u32,
    count: u32,
    sum: [f32; 2],
    pcm: [Vec<f32>; 2],
    floors: [Vec<f32>; 2],
    frames: VecDeque<Vec<f32>>,
    next: i32,
    samples: i32,
    first: bool,
}
impl Stream {
    fn new(stereo: bool, base: i32) -> Self {
        Self {
            stereo,
            phase: 0,
            count: 0,
            sum: [0.; 2],
            pcm: std::array::from_fn(|_| Vec::with_capacity(2048)),
            floors: std::array::from_fn(|_| vec![0.; SMALL + LARGE]),
            frames: VecDeque::new(),
            next: base,
            samples: 0,
            first: true,
        }
    }
    fn feed(&mut self, fft: &mut [Spectrum; 2], samples: &[f32], rate: u32) {
        let channels = if self.stereo { 2 } else { 1 };
        for chunk in samples.chunks_exact(channels) {
            if self.stereo {
                self.sum[0] += (chunk[0] + chunk[1]) * 0.5;
                self.sum[1] += (chunk[0] - chunk[1]) * 0.5;
            } else {
                self.sum[0] += chunk[0];
            }
            self.phase += 8000;
            self.count += 1;
            if self.phase < rate {
                continue;
            }
            self.phase -= rate;
            for c in 0..channels {
                self.pcm[c].push(self.sum[c] / self.count as f32);
            }
            self.sum = [0.; 2];
            self.count = 0;
            self.samples += 1;
            if self.pcm[0].len() < 2048 {
                continue;
            }
            let capacity = if self.stereo { 25 * 30 } else { WINDOW };
            let mut frame = if self.frames.len() == capacity {
                let mut f = self.frames.pop_front().unwrap();
                f.fill(0.);
                f
            } else {
                vec![0.; SMALL + LARGE]
            };
            for c in 0..channels {
                let gain = if !self.stereo {
                    1.
                } else if c == 0 {
                    1. / 1.65
                } else {
                    0.65 / 1.65
                };
                for (bank, range) in fft.iter_mut().zip([0..SMALL, SMALL..SMALL + LARGE]) {
                    bank.peaks(
                        &self.pcm[c],
                        &mut self.floors[c][range.clone()],
                        self.first,
                        &mut frame[range],
                        gain,
                    );
                }
                self.pcm[c].drain(..HOP);
            }
            self.first = false;
            self.frames.push_back(frame);
            self.next += 1;
        }
    }
    fn begin(&self) -> i32 {
        self.next - self.frames.len() as i32
    }
}

fn dot(x: &[f32], y: &[f32]) -> f32 {
    let (mut a, mut b, mut c, mut d) = (0., 0., 0., 0.);
    for (p, q) in x.chunks_exact(4).zip(y.chunks_exact(4)) {
        a += p[0] * q[0];
        b += p[1] * q[1];
        c += p[2] * q[2];
        d += p[3] * q[3];
    }
    a + b + c + d
}
struct Scores {
    rows: Vec<f32>,
    grid: Vec<f32>,
}
impl Scores {
    fn new() -> Self {
        Self {
            rows: vec![0.; WINDOW * STRIDE],
            grid: vec![0.; WIDTH * 11],
        }
    }
    fn line(&self, end: usize, speed: i32, count: usize, out: &mut [f32]) {
        out.fill(0.);
        for back in 0..count {
            let row = (end + WINDOW - 1 - back) % WINDOW;
            let shift = (-(back as f32) * speed as f32 / 50.).round_ties_even() as i32;
            let start = row * STRIDE + (PAD as i32 + shift) as usize;
            for (v, s) in out.iter_mut().zip(&self.rows[start..start + WIDTH]) {
                *v += s;
            }
        }
    }
    fn best(&mut self, end: usize, center: i32, n: usize, out: &mut [f32]) {
        let mut line = [0.; WIDTH];
        for speed in -5..=5 {
            self.line(end, speed, WINDOW, &mut line);
            let start = (speed + 5) as usize * WIDTH;
            self.grid[start..start + WIDTH].copy_from_slice(&line);
        }
        let (mean, std) = moments(&self.grid);
        let mut top = 0;
        for (i, v) in self.grid.iter().enumerate() {
            if *v > self.grid[top] {
                top = i;
            }
        }
        let col = top % WIDTH;
        let speed = (top / WIDTH) as i32 - 5;
        let mut second = f32::NEG_INFINITY;
        for (i, &v) in self.grid.iter().enumerate() {
            if (i % WIDTH).abs_diff(col) > 5 {
                second = second.max(v);
            }
        }
        self.line(end, speed, 40, &mut line);
        let (mu, sigma) = moments(&line);
        let drift = speed as f32 / 50.;
        let pos = (center + col as i32 - 200) as f32 / 25. + n as f32 / 8000. * (1. + drift * 0.5);
        out.copy_from_slice(&[
            pos,
            1. + drift,
            (self.grid[top] - mean) / std,
            (self.grid[top] - second) / std,
            (line[col] - mu) / sigma,
        ]);
    }
}
fn moments(x: &[f32]) -> (f32, f32) {
    let mean = x.iter().sum::<f32>() / x.len() as f32;
    let var = x.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / x.len() as f32;
    (mean, var.sqrt().max(1e-5))
}

struct Detail {
    fft: [Spectrum; 2],
    mic: Stream,
    reference: Stream,
    scores: [Scores; 2],
    rate: u32,
    base: Option<i32>,
    computed: i32,
    out: [f32; 11],
}
impl Detail {
    fn search(&mut self, pos: f64) -> bool {
        if self.mic.next < WINDOW as i32 || !pos.is_finite() {
            return false;
        }
        let end = self.mic.next;
        let age = (self.mic.samples - (end - 1) * 320 - 2048) as f64 / 8000.;
        let estimate = ((pos - age - 0.256) * 25.).round() as i32 - (end - 1);
        if self.base.is_none_or(|v| v.abs_diff(estimate) > 50) {
            self.base = Some(estimate);
            self.computed = 0;
        }
        let base = self.base.unwrap();
        let center = base + end - 1;
        let lo = center - WINDOW as i32 + 1 - 213;
        let hi = center + 213;
        if lo < 0 {
            return false;
        }
        if self.reference.begin() > lo
            || self.reference.next == 0
            || hi > self.reference.next + 25 * 5
        {
            let from = (lo - 25 * 3).max(0);
            if !player_seek(from as f64 / 25.) {
                return false;
            }
            self.reference = Stream::new(true, from);
        }
        while self.reference.next <= hi {
            let count = player_read();
            if count <= 0 {
                return false;
            }
            // player_data is stable until the next call to player_read.
            let samples = unsafe { std::slice::from_raw_parts(player_data(), count as usize) };
            self.reference.feed(&mut self.fft, samples, self.rate);
        }
        if self.reference.begin() > lo {
            return false;
        }
        let [small, large] = &mut self.scores;
        for i in self.computed.max(self.mic.begin())..end {
            let m = &self.mic.frames[(i - self.mic.begin()) as usize];
            let row = i as usize % WINDOW * STRIDE;
            let start = (i + base - 213 - self.reference.begin()) as usize;
            for j in 0..STRIDE {
                let r = &self.reference.frames[start + j];
                small.rows[row + j] = dot(&m[..SMALL], &r[..SMALL]);
                large.rows[row + j] = dot(&m[SMALL..], &r[SMALL..]);
            }
        }
        self.computed = end;
        small.best(end as usize, center, 1024, &mut self.out[..5]);
        large.best(end as usize, center, 2048, &mut self.out[5..10]);
        self.out[10] = age as f32;
        true
    }
}
thread_local! {static DETAIL:RefCell<Option<Detail>>=const{RefCell::new(None)};}
#[no_mangle]
pub extern "C" fn detail_open(len: u32) -> bool {
    let rate = player_open(len);
    if rate == 0 {
        return false;
    }
    DETAIL.with_borrow_mut(|d| {
        *d = Some(Detail {
            fft: [Spectrum::new(1024), Spectrum::new(2048)],
            mic: Stream::new(false, 0),
            reference: Stream::new(true, 0),
            scores: std::array::from_fn(|_| Scores::new()),
            rate,
            base: None,
            computed: 0,
            out: [0.; 11],
        })
    });
    true
}
pub fn reset() {
    DETAIL.with_borrow_mut(|d| {
        if let Some(d) = d {
            d.mic = Stream::new(false, 0);
            d.computed = 0;
            d.base = None;
        }
    })
}
pub fn feed(samples: &[f32], rate: u32) {
    DETAIL.with_borrow_mut(|d| {
        if let Some(d) = d {
            d.mic.feed(&mut d.fft, samples, rate);
        }
    })
}
#[no_mangle]
pub extern "C" fn detail_search(pos: f64) -> *const f32 {
    DETAIL.with_borrow_mut(|d| match d {
        Some(d) if d.mic.next >= WINDOW as i32 => {
            if d.search(pos) {
                d.out.as_ptr()
            } else {
                std::ptr::null()
            }
        }
        _ => std::ptr::null(),
    })
}
