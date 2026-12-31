// Mono at 8 kHz. A 64 ms Hann window advances by 20 ms. Keep both spectral
// landmarks for retrieval and level-independent changes for verification.
const N: usize = 512;
const HOP: usize = 160;
pub const FPS: usize = 50;
pub const B: usize = 32;
const EDGES: [usize; B + 1] = [
    5, 8, 11, 14, 17, 20, 23, 26, 29, 33, 37, 41, 45, 49, 54, 59, 64, 70, 76, 83, 90, 98, 106, 115,
    124, 134, 145, 157, 170, 184, 199, 215, 232,
];

#[repr(C)]
#[derive(Default, Clone, Copy)]
pub struct Frame {
    pub change: [i8; B],
    pub peaks: [u8; 5],
}
pub struct Extractor {
    window: [f32; N],
    twiddle: [(f32, f32); N / 2],
    pcm: [f32; N],
    prev: [[f32; B]; 6],
    tick: usize,
    filled: usize,
    phase: u32,
    sum: f32,
    count: u32,
}
impl Default for Extractor {
    fn default() -> Self {
        let angle = std::f32::consts::TAU;
        Self {
            window: std::array::from_fn(|i| 0.5 - 0.5 * (i as f32 * angle / (N - 1) as f32).cos()),
            twiddle: std::array::from_fn(|i| {
                let (s, c) = (-(i as f32) * angle / N as f32).sin_cos();
                (c, s)
            }),
            pcm: [0.; N],
            prev: [[0.; B]; 6],
            tick: 0,
            filled: 0,
            phase: 0,
            sum: 0.,
            count: 0,
        }
    }
}
impl Extractor {
    pub fn feed(&mut self, samples: &[f32], channels: usize, rate: u32, frames: &mut Vec<Frame>) {
        // Integrate before decimation. Preserve fractional phase across input blocks.
        for chunk in samples.chunks_exact(channels) {
            self.sum += chunk.iter().sum::<f32>() / channels as f32;
            self.count += 1;
            self.phase += 8000;
            if self.phase < rate {
                continue;
            }
            self.phase -= rate;
            self.pcm[self.filled] = self.sum / self.count as f32;
            self.count = 0;
            self.sum = 0.;
            self.filled += 1;
            if self.filled == N {
                frames.push(self.frame());
                self.pcm.copy_within(HOP.., 0);
                self.filled -= HOP;
            }
        }
    }
    fn frame(&mut self) -> Frame {
        let mut x = [(0f32, 0f32); N];
        for (i, v) in self.pcm.iter().enumerate() {
            x[i.reverse_bits() >> (usize::BITS - 9)].0 = *v * self.window[i];
        }
        let mut half = 1;
        while half < N {
            for group in x.chunks_exact_mut(2 * half) {
                let (l, r) = group.split_at_mut(half);
                for (i, (a, b)) in l.iter_mut().zip(r).enumerate() {
                    let (c, s) = self.twiddle[i * (N / 2 / half)];
                    let (u, v) = (b.0 * c - b.1 * s, b.0 * s + b.1 * c);
                    *b = (a.0 - u, a.1 - v);
                    a.0 += u;
                    a.1 += v;
                }
            }
            half *= 2;
        }
        let mut p = [0.; N / 2];
        for (i, v) in p.iter_mut().enumerate() {
            *v = x[i].0 * x[i].0 + x[i].1 * x[i].1
        }
        let mut f = Frame::default();
        for (k, (lo, hi)) in [(6, 20), (20, 41), (41, 76), (76, 134), (134, 232)]
            .into_iter()
            .enumerate()
        {
            let mut best = 0.00001;
            let mut total = 0.;
            for i in lo..hi {
                total += p[i];
                if p[i] > best && p[i] > p[i - 1] && p[i] >= p[i + 1] {
                    best = p[i];
                    f.peaks[k] = i as u8;
                }
            }
            if best * ((hi - lo) as f32) < total * 2.1 {
                f.peaks[k] = 0
            }
        }
        let mut d = [0f32; B];
        let mut norm = 0.;
        for i in 0..B {
            let val = (0.00001 + p[EDGES[i]..EDGES[i + 1]].iter().sum::<f32>()).ln();
            let short = self.prev[(self.tick + 4) % 6][i];
            let long = self.prev[self.tick % 6][i];
            self.prev[self.tick % 6][i] = val;
            d[i] = (val - 0.55 * short - 0.45 * long).clamp(-3., 3.);
            norm += d[i] * d[i];
        }
        if self.tick >= 6 && norm > 0.2 {
            let scale = 115. / norm.sqrt();
            for (v, t) in f.change.iter_mut().zip(d) {
                *v = (t * scale).round() as i8;
            }
        }
        self.tick += 1;
        f
    }
}
