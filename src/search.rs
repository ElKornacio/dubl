use crate::features::{Frame, B, FPS};
const KEYS: usize = 1 << 17;
const MAX_HITS: usize = 360;
const STRIDE: usize = 4;
fn pairs(s: &[Frame], step: usize, mut emit: impl FnMut(usize, usize)) {
    for i in (0..s.len().saturating_sub(10)).step_by(step) {
        for (a, &x) in s[i].peaks.iter().enumerate() {
            if x == 0 {
                continue;
            }
            for k in 0..2 {
                let b = if k == 0 { (a + 1) % 5 } else { (a + 3) % 5 };
                let y = s[i + if k == 0 { 5 } else { 10 }].peaks[b];
                if y != 0 {
                    emit(((k * 256 + x as usize) * 256) + y as usize, i);
                }
            }
        }
    }
}

#[derive(Default)]
pub struct Lookup {
    start: Vec<u32>,
    times: Vec<u32>,
    votes: Vec<f32>,
    signs: Vec<u64>,
}
impl Lookup {
    pub fn build(&mut self, r: &[Frame]) {
        self.start = vec![0; KEYS + 1];
        pairs(r, STRIDE, |key, _| self.start[key + 1] += 1);
        for i in 0..KEYS {
            let n = self.start[i + 1] as usize;
            self.start[i + 1] = self.start[i] + if n > MAX_HITS { 0 } else { n as u32 };
        }
        let mut cursor = self.start.clone();
        self.times = vec![0; self.start[KEYS] as usize];
        pairs(r, STRIDE, |key, t| {
            if cursor[key] < self.start[key + 1] {
                self.times[cursor[key] as usize] = t as u32;
                cursor[key] += 1;
            }
        });
        self.votes = vec![0.; r.len() / 3 + 2];
        self.signs = r.iter().map(signature).collect();
    }
    // Each query frame votes for a possible time offset. Rare pairs count more.
    fn candidates(&mut self, q: &[Frame]) -> Vec<usize> {
        self.votes.fill(0.);
        pairs(q, 1, |key, t| {
            let hits = &self.times[self.start[key] as usize..self.start[key + 1] as usize];
            if hits.is_empty() {
                return;
            }
            let weight = 1. / ((hits.len() + 1) as f32).log2();
            for &time in hits {
                if time as usize >= t {
                    self.votes[(time as usize - t) / 3] += weight
                }
            }
        });
        let mut peaks = Vec::with_capacity(24);
        if self.votes[0] >= 1.0 {
            peaks.push((self.votes[0] + 0.55 * self.votes[1], 0));
        }
        for (i, w) in self.votes.windows(3).enumerate() {
            if w[1] < w[0] || w[1] <= w[2] {
                continue;
            }
            let score = w[1] + 0.55 * (w[0] + w[2]);
            if score < 1.0 {
                continue;
            }
            let pos = peaks.partition_point(|(s, _)| *s >= score);
            if pos < 24 {
                peaks.insert(pos, (score, (i + 1) * 3 + 1));
                peaks.truncate(24)
            }
        }
        peaks.into_iter().map(|(_, off)| off + q.len()).collect()
    }
}

// Scores compare normalized movements of band energies, rather than requiring
// identical speech. The query ends at the most recently captured frame.
// The same time warp is used for every candidate in the search window.
// Calculate it once, preserving the exact frame rounding and score order.
fn offsets(n: usize, rate: f32) -> Vec<usize> {
    (0..n).map(|i| (i as f32 * rate).round() as usize).collect()
}
fn score(r: &[Frame], q: &[Frame], end: usize, offsets: &[usize]) -> f32 {
    if end > r.len() || end <= offsets[q.len() - 1] {
        return -1.;
    }
    let mut total = 0;
    for (&offset, b) in offsets.iter().zip(q.iter().rev()) {
        let a = &r[end - 1 - offset];
        let mut dp = 0i32;
        for k in 0..B {
            dp += a.change[k] as i32 * b.change[k] as i32
        }
        total += dp;
    }
    total as f32 / (115. * 115. * q.len() as f32)
}
#[derive(Default, Clone, Copy)]
pub struct Hit {
    pub pos: f32,
    pub best: f32,
    pub second: f32,
    pub rate: f32,
}
fn rank(mut scores: Vec<(usize, f32, f32)>) -> Hit {
    scores.sort_unstable_by(|a, b| b.1.total_cmp(&a.1));
    let Some(&(t, best, rate)) = scores.first() else {
        return Hit::default();
    };
    let second = scores
        .iter()
        .find(|s| s.0.abs_diff(t) > 7)
        .map_or(0., |s| s.1.max(0.));
    Hit {
        pos: t as f32 / FPS as f32,
        best,
        second,
        rate,
    }
}
pub fn search(
    index: &mut Lookup,
    r: &[Frame],
    live: &[Frame],
    seconds: f32,
    center: f32,
    rate: f32,
    radius: f32,
) -> Hit {
    let count = ((seconds * FPS as f32) as usize).min(live.len());
    if count < 30 || r.len() < count {
        return Hit::default();
    }
    let q = &live[live.len() - count..];
    let mut scores;
    if center < 0. {
        let candidates = index.candidates(q);
        if candidates.is_empty() {
            return Hit::default();
        }
        scores = Vec::with_capacity(candidates.len() * 45);
        let warps = [1., 0.96, 25. / 24.].map(|f| (f, offsets(count, f)));
        for offset in candidates {
            for t in offset.saturating_sub(7)..=offset + 7 {
                for (factor, warp) in &warps {
                    scores.push((t, score(r, q, t, warp), *factor));
                }
            }
        }
    } else {
        let mid = (center * FPS as f32).round().max(0.) as usize;
        let span = (radius * FPS as f32).round() as usize;
        let warp = offsets(count, rate);
        let range = mid.saturating_sub(span)..=(mid + span).min(r.len());
        scores = Vec::with_capacity(range.clone().count());
        for t in range {
            scores.push((t, score(r, q, t, &warp), rate));
        }
    }
    rank(scores)
}

// Pitch shifts can leave the spectral peak index with no usable votes.
// A sparse scan of band-change signs supplies candidates independently of
// spectral landmarks. Only full-resolution scores can drive the clock.
fn signature(f: &Frame) -> u64 {
    let mean = f.change.iter().map(|&x| x as i32).sum::<i32>() / B as i32;
    let mut bits = 0;
    for &x in &f.change {
        bits = (bits << 2) | ((x > 0) as u64) | (((x as i32 > mean) as u64) << 1);
    }
    bits
}
impl Lookup {
    pub fn scan(&self, r: &[Frame], live: &[Frame], rate: f32) -> Hit {
        let n = 180.min(live.len());
        if n < 100 || r.len() < n {
            return Hit::default();
        }
        let q = &live[live.len() - n..];
        let warp = offsets(n, rate);
        let stride = 5;
        let mut query = Vec::new();
        for i in (0..n).step_by(stride) {
            let v = signature(&q[n - 1 - i]);
            if v != 0 {
                query.push((warp[i], v));
            }
        }
        if query.len() < 14 {
            return Hit::default();
        }
        let mut peaks = Vec::new();
        let mut sums = [0u16; 512];
        let mut base = warp[n - 1];
        while base < self.signs.len() {
            sums.fill(0);
            let count = (self.signs.len() - base).min(sums.len() * 2).div_ceil(2);
            for &(d, mask) in &query {
                let row = &self.signs[base - d..];
                for (s, &v) in sums.iter_mut().zip(row.iter().step_by(2)).take(count) {
                    *s += (v ^ mask).count_ones() as u16;
                }
            }
            if let Some((i, &v)) = sums[..count].iter().enumerate().min_by_key(|x| x.1) {
                peaks.push((v, base + 2 * i + 1));
            }
            base += 2 * sums.len();
        }
        peaks.sort_unstable();
        let mut scores = Vec::new();
        for (_, pos) in peaks.into_iter().take(50) {
            for end in pos - 2..=pos + 2 {
                scores.push((end, score(r, q, end, &warp), rate));
            }
        }
        rank(scores)
    }
}
