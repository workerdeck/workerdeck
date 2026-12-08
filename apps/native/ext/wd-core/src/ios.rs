// The Swift views of ios/, as nsh native components.
use std::{ffi::CString, os::raw::c_void, rc::Rc};

use nsh_core::JsonValue;
use nsh_platform_ios::{ComponentContext, Components, NativeComponent};
use objc2::rc::Retained;
use objc2_ui_kit::UIView;

unsafe extern "C" {
    fn wd_probe_view_new() -> *mut c_void;
    fn wd_probe_view_set_text(view: *mut c_void, text: *const std::os::raw::c_char);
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
            unsafe { wd_probe_view_set_text(Retained::as_ptr(&self.view) as *mut c_void, text.as_ptr()) };
        }
    }
}

pub(crate) fn register(components: &Components) {
    components.register(
        "wd.probe",
        Rc::new(|_context: ComponentContext| -> Box<dyn NativeComponent> {
            let view = unsafe { Retained::from_raw(wd_probe_view_new().cast::<UIView>()) }.expect("Swift returned a view");
            Box::new(Probe { view })
        }),
    );
}
