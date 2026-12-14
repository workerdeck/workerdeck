package bi.atomic.workerdeck;

import android.graphics.Color;
import org.json.JSONException;
import org.json.JSONObject;

final class TerminalPalette {
    final int[] tones, bands;
    final int mark, faint, open, press, background, dim;

    TerminalPalette(JSONObject vars, String[] names, String[] fills) throws JSONException {
        tones = new int[names.length];
        bands = new int[fills.length];
        for (int i = 0; i < names.length; i++) {
            String name = names[i];
            switch (name) {
                case "diffAdd": name = "add-fg"; break;
                case "diffRemove": name = "del-fg"; break;
                case "diffContext": name = "diff-fg"; break;
                case "diffNumber": name = "diff-num"; break;
            }
            tones[i] = Color.parseColor(vars.getString("term-" + name));
        }
        for (int i = 0; i < fills.length; i++) {
            switch (fills[i]) {
                case "user": bands[i] = rgba(vars.getString("term-user-bg")); break;
                case "output": bands[i] = rgba(vars.getString("term-band-bg")); break;
                case "diffAdd": bands[i] = Color.parseColor(vars.getString("term-add-bg")); break;
                case "diffRemove": bands[i] = Color.parseColor(vars.getString("term-del-bg")); break;
            }
        }
        background = Color.parseColor(vars.getString("background"));
        mark = Color.parseColor(vars.getString("term-mark"));
        faint = Color.parseColor(vars.getString("term-faint"));
        dim = Color.parseColor(vars.getString("term-dim"));
        open = rgba(vars.getString("term-open-wash"));
        press = rgba(vars.getString("term-row-hover"));
    }

    private static int rgba(String css) {
        String[] fields = css.substring(4, css.length() - 1).split(" ");
        return Color.argb(Math.round(Float.parseFloat(fields[4]) * 255), Integer.parseInt(fields[0]),
            Integer.parseInt(fields[1]), Integer.parseInt(fields[2]));
    }
}
