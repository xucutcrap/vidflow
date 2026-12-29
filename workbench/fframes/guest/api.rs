// Standalone wasm32 crate. Only this module owns the drawing ABI.
#[forbid(unsafe_code)]
mod scene;

pub struct Object<'a> {
    pub id: &'a str,
    pub text: &'a str,
    pub color: u32,
    pub w: f64,
    pub h: f64,
}

pub struct Frame {
    pub t: f64,
    pub p: f64,
    pub seconds: f64,
    pub cue: u32,
    pub local: f64,
    pub u: f64,
}

#[link(wasm_import_module = "draw")]
extern "C" {
    fn shape(kind: u32, x: f64, y: f64, a: f64, b: f64, size: f64, color: u32);
    fn words(kind: u32, ptr: *const u8, len: usize, x: f64, y: f64, size: f64, color: u32);
    fn push(x: f64, y: f64, angle: f64, scale: f64, alpha: f64);
    fn pop();
}

pub struct Canvas;
impl Canvas {
    pub fn rect(&mut self, x: f64, y: f64, w: f64, h: f64, r: f64, color: u32) {
        unsafe { shape(0, x, y, w, h, r, color) }
    }
    pub fn ellipse(&mut self, x: f64, y: f64, rx: f64, ry: f64, color: u32) {
        unsafe { shape(1, x, y, rx, ry, 0., color) }
    }
    pub fn circle(&mut self, x: f64, y: f64, r: f64, color: u32) {
        self.ellipse(x, y, r, r, color)
    }
    pub fn line(&mut self, x: f64, y: f64, x2: f64, y2: f64, width: f64, color: u32) {
        unsafe { shape(2, x, y, x2, y2, width, color) }
    }
    pub fn path(&mut self, d: &str, color: u32) {
        unsafe { words(0, d.as_ptr(), d.len(), 0., 0., 0., color) }
    }
    pub fn stroke(&mut self, d: &str, width: f64, color: u32) {
        unsafe { words(1, d.as_ptr(), d.len(), 0., 0., width, color) }
    }
    pub fn text(&mut self, x: f64, y: f64, size: f64, text: &str, color: u32) {
        unsafe { words(2, text.as_ptr(), text.len(), x, y, size, color) }
    }
    pub fn push(&mut self, dx: f64, dy: f64, degrees: f64, scale: f64, opacity: f64) {
        unsafe { push(dx, dy, degrees, scale, opacity) }
    }
    pub fn pop(&mut self) {
        unsafe { pop() }
    }
}

// The host copies only the current object's id and label before each call.
static mut INPUT: [u8; 4096] = [0; 4096];
#[no_mangle]
pub extern "C" fn input() -> *mut u8 {
    std::ptr::addr_of_mut!(INPUT).cast()
}

#[no_mangle]
pub extern "C" fn render(
    id_len: usize,
    len: usize,
    color: u32,
    w: f64,
    h: f64,
    t: f64,
    p: f64,
    seconds: f64,
    cue: u32,
    local: f64,
    u: f64,
) {
    let bytes = unsafe { std::slice::from_raw_parts(input(), 4096) };
    let (id, text) = std::str::from_utf8(&bytes[..len]).unwrap().split_at(id_len);
    let object = Object {
        id,
        text,
        color,
        w,
        h,
    };
    scene::paint(
        &mut Canvas,
        &object,
        &Frame {
            t,
            p,
            seconds,
            cue,
            local,
            u,
        },
    );
}
