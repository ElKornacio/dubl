// A separate wasm instance in the playback worker. Keep only the demuxer,
// decoder and one batch of samples, including when seeking in a long file.
use super::*;
use symphonia::core::{
    codecs::Decoder,
    formats::{FormatReader, SeekMode, SeekTo},
    units::TimeBase,
};

struct Player {
    reader: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track: u32,
    rate: u32,
    clock: TimeBase,
    skip: usize,
    pcm: Vec<f32>,
    buffer: Option<SampleBuffer<f32>>,
}
impl Player {
    fn open(len: u32) -> Result<Self, Error> {
        let stream = MediaSourceStream::new(
            Box::new(Source {
                len: len as u64,
                pos: 0,
            }),
            Default::default(),
        );
        let reader = symphonia::default::get_probe()
            .format(
                &Hint::new(),
                stream,
                &Default::default(),
                &Default::default(),
            )?
            .format;
        let t = reader.default_track().ok_or(Error::Unsupported("track"))?;
        let rate = t
            .codec_params
            .sample_rate
            .ok_or(Error::Unsupported("sample rate"))?;
        let clock = t.codec_params.time_base.unwrap_or(TimeBase::new(1, rate));
        if !(8000..=96000).contains(&rate) {
            return Err(Error::Unsupported("rate"));
        }
        let decoder =
            symphonia::default::get_codecs().make(&t.codec_params, &Default::default())?;
        Ok(Self {
            track: t.id,
            reader,
            decoder,
            rate,
            clock,
            skip: 0,
            pcm: Vec::new(),
            buffer: None,
        })
    }
    fn jump(&mut self, seconds: f64) -> Result<(), Error> {
        // Decode a short pre-roll to restore AAC overlap and the MP3 bit reservoir.
        // Short lead-in packets can have irregular timestamps. Decode the
        // beginning from frame zero, as the fingerprint extractor does.
        let from = if seconds < 1. { 0. } else { seconds - 0.2 };
        let ts = (from * self.clock.denom as f64 / self.clock.numer as f64) as u64;
        let seek = self.reader.seek(
            SeekMode::Accurate,
            SeekTo::TimeStamp {
                ts,
                track_id: self.track,
            },
        )?;
        self.decoder.reset();
        let start = seek.actual_ts as f64 * self.clock.numer as f64 / self.clock.denom as f64;
        self.skip = ((seconds - start) * self.rate as f64).round() as usize;
        if self.skip > self.rate as usize * 5 {
            return Err(Error::Unsupported("seek"));
        }
        Ok(())
    }
    fn batch(&mut self) -> Result<usize, Error> {
        self.pcm.clear();
        while self.pcm.len() < self.rate as usize / 2 {
            let pkt = match self.reader.next_packet() {
                Ok(pkt) => pkt,
                Err(Error::IoError(e)) if e.kind() == io::ErrorKind::UnexpectedEof => break,
                Err(e) => return Err(e),
            };
            if pkt.track_id() != self.track {
                continue;
            }
            let decoded = self.decoder.decode(&pkt)?;
            let spec = *decoded.spec();
            let channels = spec.channels.count();
            if spec.rate != self.rate || !(1..=2).contains(&channels) {
                return Err(Error::Unsupported("output"));
            }
            let count = decoded.frames();
            let skip = count.min(self.skip);
            self.skip -= skip;
            if skip == count {
                continue;
            }
            let buf = self
                .buffer
                .get_or_insert_with(|| SampleBuffer::new(decoded.capacity() as u64, spec));
            if buf.capacity() < count * channels {
                *buf = SampleBuffer::new(decoded.capacity() as u64, spec);
            }
            buf.copy_interleaved_ref(decoded);
            let samples = &buf.samples()[skip * channels..];
            if channels == 2 {
                self.pcm.extend_from_slice(samples);
            } else {
                for x in samples {
                    self.pcm.extend_from_slice(&[*x, *x]);
                }
            }
        }
        Ok(self.pcm.len())
    }
}
thread_local! {static PLAYER:RefCell<Option<Player>>= const {RefCell::new(None)};}
#[no_mangle]
pub extern "C" fn player_open(len: u32) -> u32 {
    PLAYER.with_borrow_mut(|p| {
        *p = Player::open(len).ok();
        p.as_ref().map_or(0, |p| p.rate)
    })
}
#[no_mangle]
pub extern "C" fn player_seek(seconds: f64) -> bool {
    PLAYER.with_borrow_mut(|p| p.as_mut().is_some_and(|p| p.jump(seconds).is_ok()))
}
#[no_mangle]
pub extern "C" fn player_read() -> i32 {
    PLAYER.with_borrow_mut(|p| {
        p.as_mut()
            .and_then(|p| p.batch().ok())
            .map_or(-1, |n| n as i32)
    })
}
#[no_mangle]
pub extern "C" fn player_data() -> *const f32 {
    PLAYER.with_borrow(|p| p.as_ref().map_or(std::ptr::null(), |p| p.pcm.as_ptr()))
}
