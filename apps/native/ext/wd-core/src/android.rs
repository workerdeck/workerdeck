// The Java views of android/, as nsh native components.
use std::{
    ffi::c_void,
    rc::Rc,
    sync::{
        Mutex,
        atomic::{AtomicI64, Ordering},
    },
};

use nsh::{
    ComponentContext, Components, NativeComponent,
    jni::{
        JNIEnv, NativeMethod,
        objects::{GlobalRef, JByteArray, JClass, JString, JValue},
        sys::{jint, jlong},
    },
    permissions::{self, Permission},
};
use nsh_core::JsonValue;

const CAMERA: &str = "android.permission.CAMERA";
const SCANNER_CLASS: &str = "bi.atomic.workerdeck.ScannerView";

struct Probe(GlobalRef);

impl NativeComponent for Probe {
    fn view(&self) -> &GlobalRef {
        &self.0
    }

    fn set_prop(&mut self, env: &mut JNIEnv<'_>, name: &str, value: Option<&JsonValue>) {
        if name == "text"
            && let Ok(text) = env.new_string(value.and_then(JsonValue::as_str).unwrap_or(""))
        {
            let _ = env.call_method(self.0.as_obj(), "setText", "(Ljava/lang/String;)V", &[JValue::Object(&text)]);
        }
    }
}

// The jar's classes sit in the app class loader; a Rust-made thread only sees the system one, so go through the
// context's loader rather than FindClass.
fn load_class<'local>(env: &mut JNIEnv<'local>, context: &ComponentContext, class: &str) -> nsh::jni::errors::Result<JClass<'local>> {
    let loader = env.call_method(context.android_context().as_obj(), "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
    let name = env.new_string(class)?;
    Ok(JClass::from(env.call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?.l()?))
}

fn new_view(context: &ComponentContext, class: &str) -> nsh::jni::errors::Result<GlobalRef> {
    context.with_env(|env| {
        let class = load_class(env, context, class)?;
        let view = env.new_object(class, "(Landroid/content/Context;)V", &[JValue::Object(context.android_context().as_obj())])?;
        env.new_global_ref(view)
    })
}

struct Live {
    id: i64,
    context: ComponentContext,
    last: Option<String>,
}

static SCANNERS: Mutex<Vec<Live>> = Mutex::new(Vec::new());

fn scanner_context(id: i64, text: Option<&str>) -> Option<ComponentContext> {
    let mut list = SCANNERS.lock().ok()?;
    let live = list.iter_mut().find(|live| live.id == id)?;
    if let Some(text) = text {
        if live.last.as_deref() == Some(text) {
            return None;
        }
        live.last = Some(text.to_owned());
    }
    Some(live.context.clone())
}

extern "system" fn scanner_frame(env: JNIEnv<'_>, _class: JClass<'_>, id: jlong, luma: JByteArray<'_>, width: jint, height: jint) {
    let (Ok(width), Ok(height)) = (usize::try_from(width), usize::try_from(height)) else { return };
    let Ok(bytes) = env.convert_byte_array(&luma) else { return };
    if let Some(text) = crate::qr::decode(&bytes, width, height)
        && let Some(context) = scanner_context(id, Some(&text))
    {
        context.emit("scan", serde_json::json!({ "text": text }));
    }
}

extern "system" fn scanner_failed(mut env: JNIEnv<'_>, _class: JClass<'_>, id: jlong, reason: JString<'_>) {
    let reason: String = env.get_string(&reason).map(Into::into).unwrap_or_default();
    if let Some(context) = scanner_context(id, None) {
        context.emit("fail", serde_json::json!({ "reason": reason }));
    }
}

fn scanner_view(context: &ComponentContext, id: i64) -> nsh::jni::errors::Result<GlobalRef> {
    context.with_env(|env| {
        let class = load_class(env, context, SCANNER_CLASS)?;
        let methods = [
            NativeMethod { name: "frame".into(), sig: "(J[BII)V".into(), fn_ptr: scanner_frame as *mut c_void },
            NativeMethod { name: "failed".into(), sig: "(JLjava/lang/String;)V".into(), fn_ptr: scanner_failed as *mut c_void },
        ];
        env.register_native_methods(&class, &methods)?;
        let android = context.android_context().as_obj();
        let view = env.new_object(class, "(Landroid/content/Context;J)V", &[JValue::Object(android), JValue::Long(id)])?;
        env.new_global_ref(view)
    })
}

struct Scanner {
    view: GlobalRef,
    id: i64,
}

impl NativeComponent for Scanner {
    fn view(&self) -> &GlobalRef {
        &self.view
    }

    fn set_prop(&mut self, _env: &mut JNIEnv<'_>, _name: &str, _value: Option<&JsonValue>) {}

    fn destroy(&mut self, env: &mut JNIEnv<'_>) {
        let _ = env.call_method(self.view.as_obj(), "release", "()V", &[]);
    }
}

impl Drop for Scanner {
    fn drop(&mut self) {
        if let Ok(mut list) = SCANNERS.lock() {
            list.retain(|live| live.id != self.id);
        }
    }
}

fn new_scanner(context: ComponentContext) -> Box<dyn NativeComponent> {
    static NEXT: AtomicI64 = AtomicI64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let view = match scanner_view(&context, id) {
        Ok(view) => view,
        Err(error) => {
            log::error!("wd.scanner: {error}");
            context.emit("fail", serde_json::json!({ "reason": "unavailable" }));
            return Box::new(Probe(empty_view(&context)));
        }
    };
    if let Ok(mut list) = SCANNERS.lock() {
        list.push(Live { id, context: context.clone(), last: None });
    }
    let start = view.clone();
    crate::session::runtime().spawn(async move {
        let granted = matches!(permissions::request(&[CAMERA]).await, Ok(states) if states.first() == Some(&Permission::Granted));
        if granted {
            let _ = nsh::with_env(|env| env.call_method(start.as_obj(), "start", "()V", &[]).map(drop));
        } else {
            context.emit("fail", serde_json::json!({ "reason": "denied" }));
        }
    });
    Box::new(Scanner { view, id })
}

fn empty_view(context: &ComponentContext) -> GlobalRef {
    context
        .with_env(|env| {
            let view = env.new_object("android/view/View", "(Landroid/content/Context;)V", &[JValue::Object(context.android_context().as_obj())])?;
            env.new_global_ref(view)
        })
        .unwrap_or_else(|_| context.android_context().clone())
}

pub(crate) fn register(components: &Components) {
    components.register(
        "wd.probe",
        Rc::new(|context: ComponentContext| -> Box<dyn NativeComponent> {
            let view = new_view(&context, "bi.atomic.workerdeck.ProbeView").unwrap_or_else(|error| {
                log::error!("wd.probe: {error}");
                empty_view(&context)
            });
            Box::new(Probe(view))
        }),
    );
    components.register("wd.scanner", Rc::new(new_scanner));
    components.register("wd.transcript", Rc::new(transcript::create));
}

mod transcript;
pub(crate) use transcript::image_done;
