use std::{
    ffi::c_void,
    sync::atomic::{AtomicU64, Ordering},
};

use nsh::{
    ComponentContext, NativeComponent,
    jni::{
        JNIEnv, NativeMethod,
        objects::{GlobalRef, JClass, JObject, JString, JValue},
        sys::{jbyteArray, jdouble, jint, jlong, jstring},
    },
};
use nsh_core::JsonValue;

use crate::session;

extern "system" fn metrics(_: JNIEnv, _: JClass, handle: jint, cell: jdouble, line: jdouble, width: jdouble, font_size: jdouble) {
    session::resize(handle as u32, wdffi::Metrics { cell, line, width, font_size });
}

extern "system" fn visible(_: JNIEnv, _: JClass, handle: jint, first: jint, last: jint) {
    session::visible(handle as u32, first as u32, last as u32);
}

extern "system" fn face_generation(_: JNIEnv, _: JClass, handle: jint) -> jlong {
    crate::cast::generation(handle as u32) as jlong
}

extern "system" fn face_picture(mut env: JNIEnv, _: JClass, handle: jint, key: JString) -> jbyteArray {
    let Ok(key) = env.get_string(&key) else { return std::ptr::null_mut() };
    let key: String = key.into();
    let Some(bytes) = crate::cast::face_picture(handle as u32, &key) else { return std::ptr::null_mut() };
    env.byte_array_from_slice(&bytes).map(|array| array.into_raw()).unwrap_or(std::ptr::null_mut())
}

extern "system" fn face_ops(mut env: JNIEnv, _: JClass, handle: jint, key: JString, size: jint, dark: jint) -> jstring {
    let Ok(key) = env.get_string(&key) else { return std::ptr::null_mut() };
    let key: String = key.into();
    let Some(ops) = crate::cast::face_ops(handle as u32, &key, f64::from(size), dark != 0) else { return std::ptr::null_mut() };
    env.new_string(ops).map(JString::into_raw).unwrap_or(std::ptr::null_mut())
}

extern "system" fn identity(_: JNIEnv, _: JClass, hue: jint, dark: jint, role: jint) -> jint {
    use wd_native::vm::face::{FaceTheme, IdentityRole, identity_color};
    let role = match role {
        1 => IdentityRole::Band,
        2 => IdentityRole::FaceWash,
        _ => IdentityRole::Name,
    };
    identity_color(hue as u16, if dark == 0 { FaceTheme::Light } else { FaceTheme::Dark }, role) as jint
}

extern "system" fn cells(mut env: JNIEnv, _: JClass, text: JString) -> jint {
    let text: String = env.get_string(&text).map(Into::into).unwrap_or_default();
    wd_native::cells::text_width(&text) as jint
}

extern "system" fn rail_size(_: JNIEnv, _: JClass, handle: jint, id: jlong, height: jdouble) {
    session::rail_size(handle as u32, id as u64, height, height, false);
}

extern "system" fn rail_hit(
    _: JNIEnv,
    _: JClass,
    handle: jint,
    id: jlong,
    token: jlong,
    x: jdouble,
    y: jdouble,
    width: jdouble,
    slop: jdouble,
) {
    session::rail_hit(handle as u32, id as u64, token as u64, x, y, width, slop);
}

extern "system" fn rail_band(_: JNIEnv, _: JClass, height: jdouble, total: jdouble, offset: jdouble) -> jlong {
    let band = wd_native::scrubber::band(height, total, height, offset);
    ((band.top as jlong) << 32) | band.h as jlong
}

extern "system" fn scrub_offset(_: JNIEnv, _: JClass, fraction: jdouble, total: jdouble, height: jdouble) -> jdouble {
    wd_native::scrubber::scrub_offset(fraction, total, height)
}

extern "system" fn pin(_: JNIEnv, _: JClass, handle: jint, row: jint) {
    session::pin(handle as u32, row as u32);
}

extern "system" fn press(_: JNIEnv, _: JClass, handle: jint, row: jint, line: jint) {
    session::press(handle as u32, row as u32, line as u32);
}

extern "system" fn menu(mut env: JNIEnv, _: JClass, handle: jint, id: jlong, token: jlong, row: jint, key: JString) {
    if let Ok(key) = env.get_string(&key) {
        session::menu(handle as u32, id as u64, token as u64, row as u32, key.into());
    }
}

extern "system" fn react(mut env: JNIEnv, _: JClass, handle: jint, epoch: jlong, kind: JString, id: JString, emoji: JString) {
    if let (Ok(kind), Ok(id), Ok(emoji)) = (env.get_string(&kind), env.get_string(&id), env.get_string(&emoji)) {
        session::react(handle as u32, epoch as u64, kind.into(), id.into(), emoji.into());
    }
}

extern "system" fn background(mut env: JNIEnv, _: JClass, handle: jint, epoch: jlong, call_id: JString) {
    if let Ok(call_id) = env.get_string(&call_id) {
        session::background(handle as u32, epoch as u64, call_id.into());
    }
}

extern "system" fn image(
    mut env: JNIEnv,
    _: JClass,
    handle: jint,
    callback: JObject,
    tool: JString,
    seq: jlong,
    part: jlong,
    path: JString,
) {
    let Ok(request) = env.new_global_ref(callback) else { return };
    let (Ok(tool), Ok(path)) = (env.get_string(&tool), env.get_string(&path)) else {
        image_done(request, None);
        return;
    };
    session::image(handle as u32, session::ImageAsk { request, tool_use_id: tool.into(), seq, part, host_path: path.into() });
}

pub(crate) fn image_done(request: GlobalRef, bytes: Option<&[u8]>) {
    Sink(request).send("complete", bytes.unwrap_or_default());
}

struct Sink(GlobalRef);

impl Sink {
    fn send(&self, method: &str, bytes: &[u8]) {
        if let Err(error) = nsh::with_env(|env| {
            let array = env.byte_array_from_slice(bytes)?;
            env.call_method(self.0.as_obj(), method, "([B)V", &[JValue::Object(&array)]).map(drop)
        }) {
            log::error!("wd.transcript {method}: {error}");
        }
    }
}

impl session::Sink for Sink {
    fn menu(&self, bytes: &[u8]) {
        self.send("menu", bytes);
    }

    fn rail(&self, bytes: &[u8]) {
        self.send("rail", bytes);
    }

    fn rail_hit(&self, bytes: &[u8]) {
        self.send("railHit", bytes);
    }

    fn faces(&self) {
        if let Err(error) = nsh::with_env(|env| env.call_method(self.0.as_obj(), "faces", "()V", &[]).map(drop)) {
            log::error!("wd.transcript faces: {error}");
        }
    }

    fn layout(&self, bytes: &[u8]) {
        self.send("layout", bytes);
    }

    fn lines(&self, bytes: &[u8]) {
        self.send("lines", bytes);
    }

    fn pinned(&self, bytes: &[u8]) {
        self.send("pinned", bytes);
    }
}

struct Transcript {
    view: GlobalRef,
    id: u64,
    handle: u32,
}

impl Transcript {
    fn set(&mut self, env: &mut JNIEnv, name: &str, value: Option<&JsonValue>) -> nsh::jni::errors::Result<()> {
        let view = self.view.as_obj();
        match name {
            "session" => {
                let handle = value.and_then(JsonValue::as_u64).and_then(|v| u32::try_from(v).ok()).unwrap_or(0);
                if handle != self.handle {
                    let sink = env
                        .call_method(
                            view,
                            "bind",
                            "(IJ)Ljava/lang/Object;",
                            &[JValue::Int(handle as jint), JValue::Long(self.id as jlong)],
                        )?
                        .l()?;
                    if self.handle != 0 {
                        session::detach(self.handle, self.id);
                    }
                    if handle != 0 {
                        session::attach(handle, self.id, Box::new(Sink(env.new_global_ref(sink)?)));
                    }
                    self.handle = handle;
                }
            }
            "inset" => {
                let inset = value.and_then(JsonValue::as_f64).unwrap_or_default();
                env.call_method(view, "inset", "(D)V", &[JValue::Double(inset)])?;
            }
            "dark" => {
                let dark = value.and_then(JsonValue::as_bool).unwrap_or_default();
                env.call_method(view, "dark", "(Z)V", &[JValue::Bool(dark.into())])?;
            }
            _ => {}
        }
        Ok(())
    }
}

impl NativeComponent for Transcript {
    fn view(&self) -> &GlobalRef {
        &self.view
    }

    fn set_prop(&mut self, env: &mut JNIEnv, name: &str, value: Option<&JsonValue>) {
        if let Err(error) = self.set(env, name, value) {
            log::error!("wd.transcript {name}: {error}");
        }
    }

    fn destroy(&mut self, env: &mut JNIEnv) {
        self.set_prop(env, "session", None);
    }
}

impl Drop for Transcript {
    fn drop(&mut self) {
        if self.handle != 0 {
            session::detach(self.handle, self.id);
        }
    }
}

pub(super) fn create(context: ComponentContext) -> Box<dyn NativeComponent> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let view = context.with_env(|env| {
        let class = super::load_class(env, &context, "bi.atomic.workerdeck.TranscriptView")?;
        let methods = [
            NativeMethod { name: "railSize".into(), sig: "(IJD)V".into(), fn_ptr: rail_size as *mut c_void },
            NativeMethod { name: "railHit".into(), sig: "(IJJDDDD)V".into(), fn_ptr: rail_hit as *mut c_void },
            NativeMethod { name: "railBand".into(), sig: "(DDD)J".into(), fn_ptr: rail_band as *mut c_void },
            NativeMethod { name: "scrubOffset".into(), sig: "(DDD)D".into(), fn_ptr: scrub_offset as *mut c_void },
            NativeMethod { name: "menu".into(), sig: "(IJJILjava/lang/String;)V".into(), fn_ptr: menu as *mut c_void },
            NativeMethod {
                name: "react".into(),
                sig: "(IJLjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V".into(),
                fn_ptr: react as *mut c_void,
            },
            NativeMethod { name: "background".into(), sig: "(IJLjava/lang/String;)V".into(), fn_ptr: background as *mut c_void },
            NativeMethod { name: "pin".into(), sig: "(II)V".into(), fn_ptr: pin as *mut c_void },
            NativeMethod { name: "press".into(), sig: "(III)V".into(), fn_ptr: press as *mut c_void },
            NativeMethod {
                name: "image".into(),
                sig: "(ILjava/lang/Object;Ljava/lang/String;JJLjava/lang/String;)V".into(),
                fn_ptr: image as *mut c_void,
            },
            NativeMethod { name: "facePicture".into(), sig: "(ILjava/lang/String;)[B".into(), fn_ptr: face_picture as *mut c_void },
            NativeMethod { name: "faceGeneration".into(), sig: "(I)J".into(), fn_ptr: face_generation as *mut c_void },
            NativeMethod {
                name: "faceOps".into(),
                sig: "(ILjava/lang/String;II)Ljava/lang/String;".into(),
                fn_ptr: face_ops as *mut c_void,
            },
            NativeMethod { name: "identity".into(), sig: "(III)I".into(), fn_ptr: identity as *mut c_void },
            NativeMethod { name: "cells".into(), sig: "(Ljava/lang/String;)I".into(), fn_ptr: cells as *mut c_void },
            NativeMethod { name: "metrics".into(), sig: "(IDDDD)V".into(), fn_ptr: metrics as *mut c_void },
            NativeMethod { name: "visible".into(), sig: "(III)V".into(), fn_ptr: visible as *mut c_void },
        ];
        env.register_native_methods(&class, &methods)?;
        let theme = env.new_string(include_str!("../../../../theme.json"))?;
        let tones = env.new_string(wdffi::tone_names().join("\n"))?;
        let bands = env.new_string(wdffi::band_names().join("\n"))?;
        let marks = env.new_string(wdffi::mark_names().join("\n"))?;
        let view = env.new_object(
            class,
            "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
            &[
                JValue::Object(context.android_context().as_obj()),
                JValue::Object(&theme),
                JValue::Object(&tones),
                JValue::Object(&bands),
                JValue::Object(&marks),
            ],
        )?;
        env.new_global_ref(view)
    });
    match view {
        Ok(view) => Box::new(Transcript { view, id: NEXT.fetch_add(1, Ordering::Relaxed), handle: 0 }),
        Err(error) => {
            log::error!("wd.transcript: {error}");
            Box::new(super::Probe(super::empty_view(&context)))
        }
    }
}
