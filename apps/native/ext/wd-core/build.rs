// Builds the platform views: Swift in ios/ into a static archive the nsh iOS host links, Java in android/ into the
// jar `[package.metadata.nsh.android] libraries` names.
use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=ios");
    println!("cargo:rerun-if-changed=android/src");
    match env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("ios") => swift(),
        Ok("android") => java(),
        _ => {}
    }
}

fn swift() {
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
    let sources = files("ios", "swift");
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

// The jar lands in android/build/ (gitignored) because nsh reads library paths from Cargo.toml, not from OUT_DIR.
fn java() {
    println!("cargo:rerun-if-env-changed=ANDROID_HOME");
    println!("cargo:rerun-if-env-changed=JAVA_HOME");
    let sdk = ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .iter()
        .find_map(env::var_os)
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Android/sdk")))
        .expect("Android SDK: set ANDROID_HOME");
    let mut platforms: Vec<PathBuf> = files(sdk.join("platforms"), "").into_iter().filter(|p| p.join("android.jar").exists()).collect();
    platforms.sort_by_key(|p| p.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix("android-")).and_then(|n| n.parse::<u32>().ok()));
    let android_jar = platforms.last().expect("an SDK platform with android.jar").join("android.jar");
    let jdk = |tool: &str| env::var_os("JAVA_HOME").map_or_else(|| PathBuf::from(tool), |home| PathBuf::from(home).join("bin").join(tool));
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("classes");
    let _ = std::fs::remove_dir_all(&out);
    let mut sources = Vec::new();
    collect(PathBuf::from("android/src"), &mut sources);
    let status = Command::new(jdk("javac"))
        .args(["--release", "11", "-nowarn", "-classpath"])
        .arg(&android_jar)
        .arg("-d")
        .arg(&out)
        .args(&sources)
        .status()
        .expect("javac (set JAVA_HOME to a JDK)");
    assert!(status.success(), "javac failed");
    std::fs::create_dir_all("android/build").unwrap();
    let status = Command::new(jdk("jar")).args(["--create", "--file", "android/build/wd-native.jar", "-C"]).arg(&out).arg(".").status().expect("jar");
    assert!(status.success(), "jar failed");
}

fn collect(dir: PathBuf, sources: &mut Vec<PathBuf>) {
    for path in files(dir, "") {
        if path.is_dir() {
            collect(path, sources);
        } else if path.extension().is_some_and(|x| x == "java") {
            sources.push(path);
        }
    }
}

fn files(dir: impl Into<PathBuf>, extension: &str) -> Vec<PathBuf> {
    std::fs::read_dir(dir.into())
        .map(|entries| entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| extension.is_empty() || p.extension().is_some_and(|x| x == extension)).collect())
        .unwrap_or_default()
}

fn output(command: &mut Command) -> String {
    String::from_utf8(command.output().expect("xcrun").stdout).unwrap().trim().to_owned()
}
