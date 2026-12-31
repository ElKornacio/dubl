mod detail;
mod features;
mod playback;
mod search;
use features::{Extractor, Frame, FPS};
use search::{Hit, Lookup};
use std::{
    cell::RefCell,
    io::{self, Read, Seek, SeekFrom},
    mem::size_of,
};
use symphonia::core::{
    audio::SampleBuffer,
    errors::Error,
    io::{MediaSource, MediaSourceStream},
    probe::Hint,
};

const LIMIT: usize = FPS * 60 * 60 * 5;
#[link(wasm_import_module = "host")]
extern "C" {
    fn read_at(dest: *mut u8, offset: u32, len: u32) -> u32;
    fn progress(frames: usize);
}
struct Source {
    len: u64,
    pos: u64,
}
impl MediaSource for Source {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.len)
    }
}
impl Read for Source {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let count = self.len.saturating_sub(self.pos).min(buf.len() as u64) as u32;
        if count == 0 {
            return Ok(0);
        }
        let n = unsafe { read_at(buf.as_mut_ptr(), self.pos as u32, count) };
        self.pos += n as u64;
        Ok(n as usize)
    }
}
impl Seek for Source {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let p = match from {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::End(n) => self.len as i128 + n as i128,
            SeekFrom::Current(n) => self.pos as i128 + n as i128,
        };
        if p < 0 || p > u32::MAX as i128 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.pos = p as u64;
        Ok(self.pos)
    }
}
fn decode(len: u32, out: &mut Vec<Frame>) -> Result<(), Error> {
    let src = MediaSourceStream::new(
        Box::new(Source {
            len: len as u64,
            pos: 0,
        }),
        Default::default(),
    );
    let mut reader = symphonia::default::get_probe()
        .format(&Hint::new(), src, &Default::default(), &Default::default())?
        .format;
    let track = reader
        .default_track()
        .ok_or(Error::Unsupported("no audio"))?;
    let id = track.id;
    let mut decoder =
        symphonia::default::get_codecs().make(&track.codec_params, &Default::default())?;
    let mut ext = Extractor::default();
    let mut interleaved = None;
    let mut last = 0;
    loop {
        let pkt = match reader.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e),
        };
        if pkt.track_id() != id {
            continue;
        }
        let decoded = decoder.decode(&pkt)?;
        let spec = *decoded.spec();
        if spec.rate < 8000 || spec.rate > 192000 || spec.channels.count() == 0 {
            return Err(Error::Unsupported("rate"));
        }
        let buf = interleaved
            .get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        if buf.capacity() < decoded.frames() * spec.channels.count() {
            *buf = SampleBuffer::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        ext.feed(buf.samples(), spec.channels.count(), spec.rate, out);
        if out.len() > LIMIT {
            return Err(Error::Unsupported("length"));
        }
        if out.len() - last >= FPS * 10 {
            last = out.len();
            unsafe { progress(last) }
        }
    }
    Ok(())
}
#[derive(Default)]
struct Engine {
    reference: Vec<Frame>,
    index: Lookup,
    live: Vec<Frame>,
    mic: Extractor,
    input: Vec<f32>,
    result: [f32; 4],
}
thread_local! {static ENGINE:RefCell<Engine>=RefCell::new(Engine::default());}

#[no_mangle]
pub extern "C" fn prepare(len: u32, seconds: f32) -> usize {
    ENGINE.with_borrow_mut(|e| {
        e.reference = Vec::with_capacity(((seconds * FPS as f32) as usize).min(LIMIT) + 500);
        if decode(len, &mut e.reference).is_err() || e.reference.len() < FPS * 3 {
            return 0;
        }
        e.index.build(&e.reference);
        e.reference.len() * size_of::<Frame>()
    })
}
#[no_mangle]
pub extern "C" fn data(bytes: usize) -> *mut u8 {
    ENGINE.with_borrow_mut(|e| {
        if bytes > 0 {
            if !bytes.is_multiple_of(size_of::<Frame>()) || bytes / size_of::<Frame>() > LIMIT {
                return std::ptr::null_mut();
            }
            e.reference
                .resize(bytes / size_of::<Frame>(), Frame::default());
        }
        e.reference.as_mut_ptr() as *mut u8
    })
}
#[no_mangle]
pub extern "C" fn rebuild() {
    ENGINE.with_borrow_mut(|e| e.index.build(&e.reference))
}
#[no_mangle]
pub extern "C" fn reset() {
    ENGINE.with_borrow_mut(|e| {
        e.mic = Extractor::default();
        e.live.clear();
        detail::reset();
    })
}
#[no_mangle]
pub extern "C" fn input(n: usize) -> *mut f32 {
    ENGINE.with_borrow_mut(|e| {
        e.input.resize(n, 0.);
        e.input.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn push(rate: u32) -> usize {
    ENGINE.with_borrow_mut(|e| {
        e.mic.feed(&e.input, 1, rate, &mut e.live);
        detail::feed(&e.input, rate);
        if e.live.len() > FPS * 12 {
            e.live.drain(..e.live.len() - FPS * 10);
        }
        e.live.len()
    })
}
#[no_mangle]
pub extern "C" fn locate(window: f32, center: f32, rate: f32, radius: f32) -> *const f32 {
    ENGINE.with_borrow_mut(|e| {
        let Hit {
            pos,
            best,
            second,
            rate,
        } = search::search(
            &mut e.index,
            &e.reference,
            &e.live,
            window,
            center,
            rate,
            radius,
        );
        e.result = [pos, best, second, rate];
        e.result.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn scan(rate: f32) -> *const f32 {
    ENGINE.with_borrow_mut(|e| {
        let h = e.index.scan(&e.reference, &e.live, rate);
        e.result = [h.pos, h.best, h.second, h.rate];
        e.result.as_ptr()
    })
}
