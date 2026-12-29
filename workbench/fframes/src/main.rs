// Only VidFlow creates the SVG. A sandboxed painter can supply fixed-size pixels only.
use fframes::{Color, CpuFrameRenderer, FrameRenderer, usvgr};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::Arc;

struct Painting {
    width: u32,
    height: u32,
    channels: usize,
}

impl Painting {
    fn read(&self, input: &mut impl Read) -> io::Result<usvgr::PreloadedImageData> {
        let count = (self.width * self.height) as usize;
        let mut pixels = vec![0; count * 4];
        input.read_exact(&mut pixels[..count * self.channels])?;
        if self.channels == 3 {
            for i in (0..count).rev() {
                pixels.copy_within(3 * i..3 * i + 3, 4 * i);
                pixels[4 * i + 3] = 255;
            }
        }
        Ok(usvgr::PreloadedImageData {
            id: "painting".into(),
            data: pixels.into(),
            width: self.width,
            height: self.height,
        })
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["--version"] {
        println!("vidflow-fframes 2");
        return Ok(());
    }
    let mut input = io::stdin().lock();
    let painting = match args.as_slice() {
        [] => None,
        [format, width, height] => {
            let width: u32 = width.parse()?;
            let height: u32 = height.parse()?;
            if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
                return Err("invalid canvas dimensions".into());
            }
            let channels = match format.as_str() {
                "rgb24" => 3,
                "rgba" => 4,
                _ => return Err("invalid pixel format".into()),
            };
            Some(Painting { width, height, channels })
        }
        _ => return Err("expected pixel format, width and height".into()),
    };
    let mut timeline = if painting.is_some() {
        Some(BufReader::new(File::open("composition.svgline")?))
    } else {
        None
    };
    let mut fonts = usvgr::fontdb::Database::new();
    fonts.load_system_fonts();
    let mut renderer = CpuFrameRenderer::default();
    let mut out = io::stdout().lock();
    let mut line = String::new();
    loop {
        line.clear();
        let source: &mut dyn BufRead = match timeline.as_mut() {
            Some(file) => file,
            None => &mut input,
        };
        if source.read_line(&mut line)? == 0 {
            break;
        }
        let mut images = HashMap::new();
        if let Some(ref layer) = painting {
            images.insert("painting".into(), Arc::new(layer.read(&mut input)?));
        }
        let options = usvgr::Options {
            image_data: Some(&images),
            ..Default::default()
        };
        let tree = usvgr::Tree::from_str(&line, &options, &fonts)?;
        let size = tree.size().to_int_size();
        let frame = renderer.render_tree(&tree, Color::WHITE, size.width(), size.height())?;
        out.write_all(&frame.pixels)?;
    }
    Ok(())
}
