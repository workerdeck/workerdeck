package bi.atomic.workerdeck;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

// Secrets sealed with an AES key that never leaves the Android Keystore; the sealed bytes live in private prefs.
public final class Secrets {
    private static final String KEY = "wd-secrets";
    private static final String PREFS = "wd-secrets";

    private Secrets() {}

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY)) {
            return ((KeyStore.SecretKeyEntry) store.getEntry(KEY, null)).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return generator.generateKey();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String load(Context context, String name) throws Exception {
        String sealed = prefs(context).getString(name, null);
        if (sealed == null) {
            return null;
        }
        ByteBuffer bytes = ByteBuffer.wrap(Base64.decode(sealed, Base64.NO_WRAP));
        byte[] iv = new byte[bytes.get()];
        bytes.get(iv);
        byte[] body = new byte[bytes.remaining()];
        bytes.get(body);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
        return new String(cipher.doFinal(body), StandardCharsets.UTF_8);
    }

    public static void save(Context context, String name, String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = cipher.getIV();
        byte[] body = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        ByteBuffer bytes = ByteBuffer.allocate(1 + iv.length + body.length);
        bytes.put((byte) iv.length).put(iv).put(body);
        prefs(context).edit().putString(name, Base64.encodeToString(bytes.array(), Base64.NO_WRAP)).apply();
    }

    public static void delete(Context context, String name) {
        prefs(context).edit().remove(name).apply();
    }
}
