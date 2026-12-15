//! WorkerDeck's Rust under the TSX screens: `crates/core` (`wd-native`), imported as `wd-core`.

use nsh_core::prelude::*;

mod agent_form;
mod cast;
mod face;
mod gateways;
mod mcp;
mod pickers;
mod pictures;
mod presence;
mod project_icons;
mod prompt;
#[cfg(any(target_os = "android", test))]
mod qr;
mod secrets;
mod session;
mod sessions;

/// What `wd-core` exports to TSX.
#[native_module("wd-core")]
fn native(registry: &mut Registry) {
    registry.module::<Core>().module::<face::Faces>().module::<gateways::Gateways>().module::<sessions::Sessions>().module::<session::Session>().module::<prompt::Answers>().module::<pictures::Pictures>().module::<project_icons::ProjectIcons>();
    registry.fake("wd-core/secrets", std::sync::Arc::new(secrets::Headless));
}

/// The shared Rust core: wire rules, view models and the session controller.
#[module]
pub struct Core;

#[module]
impl Core {
    /// The gateway protocol version this build speaks.
    pub fn protocol_version() -> i64 {
        wd_native::protocol::PROTOCOL_VERSION
    }
}

#[cfg(target_os = "ios")]
mod ios;

#[cfg(target_os = "ios")]
#[native_components(ios)]
fn components(components: &nsh_platform_ios::Components) {
    ios::register(components);
}

#[cfg(target_os = "android")]
mod android;

#[cfg(target_os = "android")]
#[native_components(android)]
fn components(components: &nsh::Components) {
    android::register(components);
}
