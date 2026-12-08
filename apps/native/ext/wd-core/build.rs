// Compiles the Swift views in ios/ into a static archive the nsh iOS host links.
use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=ios");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("ios") {
        return;
    }
    let abi = env::var("CARGO_CFG_TARGET_ABI").unwrap_or_default();
    let (sdk, triple) = match abi.as_str() {
        "sim" => ("iphonesimulator", "arm64-apple-ios18.0-simulator"),
        "macabi" => ("macosx", "arm64-apple-ios18.0-macabi"),
        _ => ("iphoneos", "arm64-apple-ios18.0"),
    };
    let sdk_path = output(Command::new("xcrun").args(["--sdk", sdk, "--show-sdk-path"]));
    let toolchain = output(Command::new("xcrun").args(["--find", "swiftc"]));
    let toolchain_lib = PathBuf::from(toolchain).parent().unwrap().parent().unwrap().join("lib/swift").join(if abi == "macabi" { "maccatalyst" } else { sdk });
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let sources: Vec<PathBuf> = std::fs::read_dir("ios")
        .unwrap()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "swift"))
        .collect();
    let status = Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-library", "-static", "-O", "-module-name", "WDNative"])
        .args(["-target", triple, "-sdk", &sdk_path])
        .arg("-o")
        .arg(out.join("libwdswift.a"))
        .args(&sources)
        .status()
        .expect("swiftc");
    assert!(status.success(), "swiftc failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static:+whole-archive=wdswift");
    println!("cargo:rustc-link-search=native={sdk_path}/usr/lib/swift");
    println!("cargo:rustc-link-search=native={}", toolchain_lib.display());
}

fn output(command: &mut Command) -> String {
    String::from_utf8(command.output().expect("xcrun").stdout).unwrap().trim().to_owned()
}
