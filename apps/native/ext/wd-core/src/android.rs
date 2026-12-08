// The Java views of android/, as nsh native components.
use std::rc::Rc;

use nsh::{
    ComponentContext, Components, NativeComponent,
    jni::{
        JNIEnv,
        objects::{GlobalRef, JClass, JValue},
    },
};
use nsh_core::JsonValue;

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
fn new_view(context: &ComponentContext, class: &str) -> nsh::jni::errors::Result<GlobalRef> {
    context.with_env(|env| {
        let android = context.android_context().as_obj();
        let loader = env.call_method(android, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
        let name = env.new_string(class)?;
        let class = env.call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?.l()?;
        let view = env.new_object(JClass::from(class), "(Landroid/content/Context;)V", &[JValue::Object(android)])?;
        env.new_global_ref(view)
    })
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
}
