// One secret blob per name in the platform's store: the Keychain on Apple platforms, a Keystore-sealed entry on
// Android (`android/src/.../Secrets.java`), memory elsewhere (the headless test runner).

const SERVICE: &str = "bi.atomic.workerdeck.native";

#[cfg(target_vendor = "apple")]
mod store {
    use security_framework::passwords::{get_generic_password, set_generic_password};

    pub fn load(name: &str) -> Result<Option<String>, String> {
        match get_generic_password(super::SERVICE, name) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|e| e.to_string()),
            Err(error) if error.code() == -25300 => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        set_generic_password(super::SERVICE, name, value.as_bytes()).map_err(|e| e.to_string())
    }

}

#[cfg(target_os = "android")]
mod store {
    use nsh::jni::{
        JNIEnv,
        objects::{JClass, JObject, JValue},
    };

    fn with_secrets<R>(f: impl FnOnce(&mut JNIEnv<'_>, &JClass<'_>, &JObject<'_>) -> nsh::jni::errors::Result<R>) -> Result<R, String> {
        nsh::with_env(|env| {
            let activity = nsh::presenting_activity(env)?.ok_or(nsh::jni::errors::Error::NullPtr("no activity"))?;
            let loader = env.call_method(activity.as_obj(), "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?.l()?;
            let name = env.new_string("bi.atomic.workerdeck.Secrets")?;
            let class = JClass::from(env.call_method(&loader, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", &[JValue::Object(&name)])?.l()?);
            f(env, &class, activity.as_obj())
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

#[cfg(not(any(target_vendor = "apple", target_os = "android")))]
mod store {
    use std::{collections::HashMap, sync::Mutex};

    static SECRETS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

    pub fn load(name: &str) -> Result<Option<String>, String> {
        Ok(SECRETS.lock().map_err(|e| e.to_string())?.as_ref().and_then(|m| m.get(name).cloned()))
    }

    pub fn save(name: &str, value: &str) -> Result<(), String> {
        SECRETS.lock().map_err(|e| e.to_string())?.get_or_insert_default().insert(name.to_owned(), value.to_owned());
        Ok(())
    }

}

pub use store::{load, save};
