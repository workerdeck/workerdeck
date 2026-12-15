// One secret blob per name in the platform's store: the Keychain on Apple platforms, a Keystore-sealed entry on
// Android (`android/src/.../Secrets.java`), memory in the headless test runner (which reports iOS on a Mac) and elsewhere.
// The iOS simulator keeps files in the app's data directory instead: nsh signs its dev host ad hoc without the
// keychain entitlement, so the Keychain answers errSecMissingEntitlement there.

use std::sync::atomic::{AtomicBool, Ordering};

use nsh_core::{JsonValue, fake::Fake};

#[cfg(all(target_vendor = "apple", not(target_abi = "sim")))]
mod platform {
    use security_framework::passwords::{get_generic_password, set_generic_password};

    const SERVICE: &str = "bi.atomic.workerdeck.native";

    pub fn load(name: &str) -> Result<Option<String>, String> {
        match get_generic_password(SERVICE, name) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|e| e.to_string()),
            Err(error) if error.code() == -25300 => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        set_generic_password(SERVICE, name, value.as_bytes()).map_err(|e| e.to_string())
    }

}

#[cfg(all(target_os = "ios", target_abi = "sim"))]
mod platform {
    use std::path::PathBuf;

    fn path(name: &str) -> Result<PathBuf, String> {
        let dir = nsh_core::prelude::data_dir().ok_or("no data directory")?.join("secrets");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir.join(name))
    }

    pub fn load(name: &str) -> Result<Option<String>, String> {
        match std::fs::read_to_string(path(name)?) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        std::fs::write(path(name)?, value).map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "android")]
mod platform {
    use nsh::jni::{
        JNIEnv,
        objects::{JClass, JObject, JValue},
    };

    fn with_secrets<R>(f: impl FnOnce(&mut JNIEnv<'_>, &JClass<'_>, &JObject<'_>) -> nsh::jni::errors::Result<R>) -> Result<R, String> {
        nsh::with_env(|env| {
            // The application context nsh hands `ndk-context` at start: the engine thread has no presenting activity.
            // SAFETY: nsh keeps it as a global reference for the life of the process.
            let context = unsafe { JObject::from_raw(ndk_context::android_context().context().cast()) };
            let loader = env.call_method(&context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
            let name = env.new_string("bi.atomic.workerdeck.Secrets")?;
            let class = JClass::from(env.call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?.l()?);
            f(env, &class, &context)
        })
        .map_err(|e| e.to_string())
    }

    pub fn load(name: &str) -> Result<Option<String>, String> {
        with_secrets(|env, class, context| {
            let name = env.new_string(name)?;
            let value = env
                .call_static_method(class, "load", "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;", &[JValue::Object(context), JValue::Object(&name)])?
                .l()?;
            if value.is_null() { Ok(None) } else { Ok(Some(env.get_string(&value.into())?.into())) }
        })
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        with_secrets(|env, class, context| {
            let name = env.new_string(name)?;
            let value = env.new_string(value)?;
            env.call_static_method(
                class,
                "save",
                "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)V",
                &[JValue::Object(context), JValue::Object(&name), JValue::Object(&value)],
            )?;
            Ok(())
        })
    }

}

mod memory {
    use std::collections::HashMap;

    use nsh_core::prelude::*;

    // Per surface, so each headless test starts with an empty store.
    #[derive(Debug, Clone, Default, PartialEq)]
    struct Memory(HashMap<String, String>);

    pub fn load(name: &str) -> Result<Option<String>, String> {
        Ok(global::<Memory>().get().0.get(name).cloned())
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        global::<Memory>().update(|memory| {
            memory.0.insert(name.to_owned(), value.to_owned());
        });
        Ok(())
    }

}

#[cfg(target_os = "macos")]
fn durable() -> bool {
    use nsh_core::prelude::*;
    os() == nsh_core::platform::Os::MacOs
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn durable() -> bool {
    true
}

#[cfg(not(any(target_vendor = "apple", target_os = "android")))]
fn durable() -> bool {
    false
}

// Set by the headless driver (`nsh test`) through the fake it installs before an app starts, and never in an app:
// a test keeps its secrets in memory whatever `platform` it asks for, so a macOS run never writes the real Keychain.
static HEADLESS: AtomicBool = AtomicBool::new(false);

pub(crate) struct Headless;

impl Fake for Headless {
    fn install(&self) {
        HEADLESS.store(true, Ordering::Relaxed);
    }

    fn call(&self, method: &str, _args: &[JsonValue]) -> Result<JsonValue, String> {
        match method {
            "durable" => Ok(JsonValue::Bool(!HEADLESS.load(Ordering::Relaxed))),
            _ => Err(format!("no method `{method}`")),
        }
    }
}

fn kept() -> bool {
    !HEADLESS.load(Ordering::Relaxed) && durable()
}

pub fn load(name: &str) -> Result<Option<String>, String> {
    #[cfg(any(target_vendor = "apple", target_os = "android"))]
    if kept() {
        return platform::load(name);
    }
    memory::load(name)
}

pub fn save(name: &str, value: &str) -> Result<(), String> {
    #[cfg(any(target_vendor = "apple", target_os = "android"))]
    if kept() {
        return platform::save(name, value);
    }
    memory::save(name, value)
}
