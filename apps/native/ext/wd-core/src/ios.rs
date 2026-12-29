// The Swift views of ios/, as nsh native components.
use std::{
    ffi::CString,
    os::raw::{c_char, c_void},
    rc::Rc,
    sync::{
        Mutex, Once,
        atomic::{AtomicU64, Ordering},
    },
};

use nsh_core::JsonValue;
use nsh_platform_ios::{ComponentContext, Components, NativeComponent};
use objc2::rc::Retained;
use objc2_ui_kit::UIView;
use wdffi::Metrics;

use crate::session;

unsafe extern "C" {
    fn wd_probe_view_new() -> *mut c_void;
    fn wd_probe_view_set_text(view: *mut c_void, text: *const c_char);
    fn wd_transcript_names(tones: *const c_char, bands: *const c_char, marks: *const c_char);
    fn wd_transcript_view_new() -> *mut c_void;
    fn wd_transcript_view_set_session(view: *mut c_void, handle: u64);
    fn wd_transcript_view_set_binding(view: *mut c_void, id: u64);
    fn wd_transcript_view_set_inset(view: *mut c_void, bottom: f64);
    fn wd_transcript_sink_new(view: *mut c_void) -> *mut c_void;
    fn wd_transcript_sink_layout(sink: *mut c_void, bytes: *const u8, len: isize);
    fn wd_transcript_sink_lines(sink: *mut c_void, bytes: *const u8, len: isize);
    fn wd_transcript_sink_pinned(sink: *mut c_void, bytes: *const u8, len: isize);
    fn wd_transcript_sink_rail_sized(sink: *mut c_void, height: f64, viewport: f64);
    fn wd_transcript_sink_rail(sink: *mut c_void, bytes: *const u8, len: isize);
    fn wd_transcript_sink_rail_hit(sink: *mut c_void, bytes: *const u8, len: isize);
    fn wd_transcript_sink_faces(sink: *mut c_void);
    fn wd_transcript_sink_menu(sink: *mut c_void, bytes: *const u8, len: isize);
    fn wd_transcript_sink_release(sink: *mut c_void);
    fn wd_transcript_image_done(request: u64, bytes: *const u8, len: isize, ok: bool);
    fn wd_scanner_view_new(id: u64) -> *mut c_void;
}

static SCANNERS: Mutex<Vec<(u64, ComponentContext)>> = Mutex::new(Vec::new());

fn scanner_emit(id: u64, name: &str, data: JsonValue) {
    let context = SCANNERS.lock().ok().and_then(|list| list.iter().find(|(key, _)| *key == id).map(|(_, cx)| cx.clone()));
    if let Some(context) = context {
        context.emit(name, data);
    }
}

#[unsafe(no_mangle)]
extern "C" fn wd_scanner_found(id: u64, text: *const c_char) {
    scanner_emit(id, "scan", serde_json::json!({ "text": owned(text) }));
}

#[unsafe(no_mangle)]
extern "C" fn wd_scanner_failed(id: u64, reason: *const c_char) {
    scanner_emit(id, "fail", serde_json::json!({ "reason": owned(reason) }));
}

struct Scanner {
    view: Retained<UIView>,
    id: u64,
}

impl NativeComponent for Scanner {
    fn view(&self) -> &UIView {
        &self.view
    }

    fn set_prop(&mut self, _name: &str, _value: Option<&JsonValue>) {}
}

impl Drop for Scanner {
    fn drop(&mut self) {
        if let Ok(mut list) = SCANNERS.lock() {
            list.retain(|(key, _)| *key != self.id);
        }
    }
}

pub(crate) fn image_done(request: u64, bytes: Option<&[u8]>) {
    let (ptr, len) = bytes.map_or((std::ptr::null(), 0), |b| (b.as_ptr(), b.len() as isize));
    // SAFETY: the Swift side copies the bytes before it returns.
    unsafe { wd_transcript_image_done(request, ptr, len, bytes.is_some()) };
}

fn owned(text: *const c_char) -> String {
    if text.is_null() {
        return String::new();
    }
    // SAFETY: Swift passes a NUL-terminated string that lives for the call.
    unsafe { std::ffi::CStr::from_ptr(text) }.to_string_lossy().into_owned()
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_image(handle: u64, request: u64, tool_use_id: *const c_char, seq: i64, part: i64, host_path: *const c_char) {
    let ask = session::ImageAsk { request, tool_use_id: owned(tool_use_id), seq, part, host_path: owned(host_path) };
    session::image(handle as u32, ask);
}

// A speaker lane face key's animal as drawing ops (`cast::face_ops`), null for none (a person, an unknown peer): the
// caller frees it with `wd_speaker_face_free`.
#[unsafe(no_mangle)]
extern "C" fn wd_speaker_face(handle: u64, key: *const c_char, size: f64, dark: bool) -> *mut c_char {
    crate::cast::face_ops(handle as u32, &owned(key), size, dark)
        .and_then(|ops| CString::new(ops).ok())
        .map_or(std::ptr::null_mut(), CString::into_raw)
}

#[unsafe(no_mangle)]
extern "C" fn wd_speaker_face_free(ops: *mut c_char) {
    if !ops.is_null() {
        // SAFETY: `ops` came from `wd_speaker_face`'s `CString::into_raw` and is freed once.
        drop(unsafe { CString::from_raw(ops) });
    }
}

// A person's picture for a face key (`cast::face_picture`), its encoded bytes with their length in `len`; null for
// none yet (the initial tile). The caller frees it with `wd_speaker_picture_free` and the same length.
#[unsafe(no_mangle)]
extern "C" fn wd_speaker_picture(handle: u64, key: *const c_char, len: *mut usize) -> *mut u8 {
    let Some(bytes) = crate::cast::face_picture(handle as u32, &owned(key)) else { return std::ptr::null_mut() };
    let boxed: Box<[u8]> = bytes.as_slice().into();
    // SAFETY: `len` is the caller's out parameter, valid for one write.
    unsafe { *len = boxed.len() };
    Box::into_raw(boxed).cast::<u8>()
}

#[unsafe(no_mangle)]
extern "C" fn wd_speaker_picture_free(bytes: *mut u8, len: usize) {
    if !bytes.is_null() {
        // SAFETY: `bytes` and `len` came from `wd_speaker_picture`'s boxed slice and it is freed once.
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(bytes, len)) });
    }
}

// Bumps when a face of the session's cast changes: the renderer's face cache keys on it.
#[unsafe(no_mangle)]
extern "C" fn wd_speaker_face_generation(handle: u64) -> u64 {
    crate::cast::generation(handle as u32)
}

// A hue's colour in a theme, ARGB: `role` 0 a name, 1 a prompt band, 2 a face's wash.
#[unsafe(no_mangle)]
extern "C" fn wd_identity_color(hue: u16, dark: bool, role: u8) -> u32 {
    use wd_native::vm::face::{FaceTheme, IdentityRole, identity_color};
    let role = match role {
        1 => IdentityRole::Band,
        2 => IdentityRole::FaceWash,
        _ => IdentityRole::Name,
    };
    identity_color(hue, if dark { FaceTheme::Dark } else { FaceTheme::Light }, role)
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_metrics(handle: u64, cell: f64, line: f64, width: f64, font_size: f64) {
    session::resize(handle as u32, Metrics { cell, line, width, font_size });
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_visible(handle: u64, first: i32, last: i32) {
    session::visible(handle as u32, first.max(0) as u32, last.max(0) as u32);
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_pin(handle: u64, row: i32) {
    session::pin(handle as u32, row.max(0) as u32);
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_press(handle: u64, row: i32, line: i32) {
    session::press(handle as u32, row.max(0) as u32, line.max(0) as u32);
}

// UTF-8 with its length, so an id holding a NUL (legal in the protocol) arrives whole; `None` for invalid UTF-8.
fn sized(bytes: *const u8, len: usize) -> Option<String> {
    if bytes.is_null() {
        return (len == 0).then(String::new);
    }
    // SAFETY: Swift passes `len` readable bytes that live for the call.
    String::from_utf8(unsafe { std::slice::from_raw_parts(bytes, len) }.to_vec()).ok()
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_menu(handle: u64, binding: u64, token: u64, row: i32, key: *const u8, key_len: usize) {
    if let Some(key) = sized(key, key_len) {
        session::menu(handle as u32, binding, token, row.max(0) as u32, key);
    }
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_react(
    handle: u64, epoch: u64, kind: *const u8, kind_len: usize, id: *const u8, id_len: usize, emoji: *const u8, emoji_len: usize,
) {
    if let (Some(kind), Some(id), Some(emoji)) = (sized(kind, kind_len), sized(id, id_len), sized(emoji, emoji_len)) {
        session::react(handle as u32, epoch, kind, id, emoji);
    }
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_background(handle: u64, epoch: u64, call_id: *const u8, call_len: usize) {
    if let Some(call_id) = sized(call_id, call_len) {
        session::background(handle as u32, epoch, call_id);
    }
}

// The iOS transcript rests at the top of its viewport when it is shorter, so the rail is never bottom aligned.
#[unsafe(no_mangle)]
extern "C" fn wd_transcript_rail_size(handle: u64, binding: u64, rail: f64, viewport: f64) {
    session::rail_size(handle as u32, binding, rail, viewport, false);
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_rail_hit(handle: u64, binding: u64, token: u64, x: f64, y: f64, width: f64, slop: f64) {
    session::rail_hit(handle as u32, binding, token, x, y, width, slop);
}

// The viewport's band on the rail: its height, and its top in `top`.
#[unsafe(no_mangle)]
extern "C" fn wd_transcript_rail_band(rail: f64, total: f64, viewport: f64, offset: f64, top: *mut f64) -> f64 {
    let band = wd_native::scrubber::band(rail, total, viewport, offset);
    // SAFETY: `top` is the caller's out parameter, valid for one write.
    unsafe { *top = band.top };
    band.h
}

#[unsafe(no_mangle)]
extern "C" fn wd_transcript_scrub_offset(fraction: f64, total: f64, viewport: f64) -> f64 {
    wd_native::scrubber::scrub_offset(fraction, total, viewport)
}

fn ptr(view: &Retained<UIView>) -> *mut c_void {
    Retained::as_ptr(view) as *mut c_void
}

struct Probe {
    view: Retained<UIView>,
}

impl NativeComponent for Probe {
    fn view(&self) -> &UIView {
        &self.view
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name == "text" {
            let text = CString::new(value.and_then(JsonValue::as_str).unwrap_or("")).unwrap_or_default();
            unsafe { wd_probe_view_set_text(ptr(&self.view), text.as_ptr()) };
        }
    }
}

// The Swift sink holds the view weakly and hops to the main thread itself, so the worker may call it from its thread.
// It is made after `set_session` and keeps the view's bind epoch from then: a later bind makes it deaf.
struct SwiftSink(*mut c_void);

unsafe impl Send for SwiftSink {}

impl session::Sink for SwiftSink {
    fn layout(&self, bytes: &[u8]) {
        unsafe { wd_transcript_sink_layout(self.0, bytes.as_ptr(), bytes.len() as isize) };
    }

    fn lines(&self, bytes: &[u8]) {
        unsafe { wd_transcript_sink_lines(self.0, bytes.as_ptr(), bytes.len() as isize) };
    }

    fn pinned(&self, bytes: &[u8]) {
        unsafe { wd_transcript_sink_pinned(self.0, bytes.as_ptr(), bytes.len() as isize) };
    }

    fn rail_sized(&self, height: f64, viewport: f64) {
        unsafe { wd_transcript_sink_rail_sized(self.0, height, viewport) };
    }

    fn rail(&self, bytes: &[u8]) {
        unsafe { wd_transcript_sink_rail(self.0, bytes.as_ptr(), bytes.len() as isize) };
    }

    fn rail_hit(&self, bytes: &[u8]) {
        unsafe { wd_transcript_sink_rail_hit(self.0, bytes.as_ptr(), bytes.len() as isize) };
    }

    fn faces(&self) {
        unsafe { wd_transcript_sink_faces(self.0) };
    }

    fn menu(&self, bytes: &[u8]) {
        unsafe { wd_transcript_sink_menu(self.0, bytes.as_ptr(), bytes.len() as isize) };
    }
}

impl Drop for SwiftSink {
    fn drop(&mut self) {
        unsafe { wd_transcript_sink_release(self.0) };
    }
}

struct Transcript {
    view: Retained<UIView>,
    id: u64,
    session: Option<u32>,
}

impl Transcript {
    fn bind(&mut self, handle: Option<u32>) {
        if handle == self.session {
            return;
        }
        if let Some(old) = self.session.take() {
            session::detach(old, self.id);
        }
        unsafe { wd_transcript_view_set_session(ptr(&self.view), u64::from(handle.unwrap_or(0))) };
        if let Some(handle) = handle {
            let sink = SwiftSink(unsafe { wd_transcript_sink_new(ptr(&self.view)) });
            session::attach(handle, self.id, Box::new(sink));
            self.session = Some(handle);
        }
    }
}

impl NativeComponent for Transcript {
    fn view(&self) -> &UIView {
        &self.view
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        if name == "session" {
            let handle = value.and_then(JsonValue::as_u64).and_then(|h| u32::try_from(h).ok()).filter(|h| *h > 0);
            self.bind(handle);
        }
        if name == "inset" {
            let bottom = value.and_then(JsonValue::as_f64).unwrap_or(0.0).max(0.0);
            unsafe { wd_transcript_view_set_inset(ptr(&self.view), bottom) };
        }
    }
}

impl Drop for Transcript {
    fn drop(&mut self) {
        if let Some(old) = self.session.take() {
            session::detach(old, self.id);
        }
    }
}

fn names() {
    static NAMES: Once = Once::new();
    NAMES.call_once(|| {
        let tones = CString::new(wdffi::tone_names().join("\n")).unwrap_or_default();
        let bands = CString::new(wdffi::band_names().join("\n")).unwrap_or_default();
        let marks = CString::new(wdffi::mark_names().join("\n")).unwrap_or_default();
        unsafe { wd_transcript_names(tones.as_ptr(), bands.as_ptr(), marks.as_ptr()) };
    });
}

pub(crate) fn register(components: &Components) {
    components.register(
        "wd.probe",
        Rc::new(|_context: ComponentContext| -> Box<dyn NativeComponent> {
            let view = unsafe { Retained::from_raw(wd_probe_view_new().cast::<UIView>()) }.expect("Swift returned a view");
            Box::new(Probe { view })
        }),
    );
    components.register(
        "wd.transcript",
        Rc::new(|_context: ComponentContext| -> Box<dyn NativeComponent> {
            static NEXT: AtomicU64 = AtomicU64::new(1);
            names();
            let view = unsafe { Retained::from_raw(wd_transcript_view_new().cast::<UIView>()) }.expect("Swift returned a view");
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            unsafe { wd_transcript_view_set_binding(ptr(&view), id) };
            Box::new(Transcript { view, id, session: None })
        }),
    );
    components.register(
        "wd.scanner",
        Rc::new(|context: ComponentContext| -> Box<dyn NativeComponent> {
            static NEXT: AtomicU64 = AtomicU64::new(1);
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            if let Ok(mut list) = SCANNERS.lock() {
                list.push((id, context));
            }
            let view = unsafe { Retained::from_raw(wd_scanner_view_new(id).cast::<UIView>()) }.expect("Swift returned a view");
            Box::new(Scanner { view, id })
        }),
    );
}
