package bi.atomic.workerdeck;

import android.graphics.Color;
import org.json.JSONException;
import org.json.JSONObject;

final class TerminalPalette {
    final int[] tones, bands;
    private final String[] toneNames;
    private final int[][] identities = new int[3][360];
    private final boolean dark;
    private int userBand = -1;
    final int mark, faint, open, press, background, dim, popover, border;

    TerminalPalette(JSONObject vars, String[] names, String[] fills, boolean dark) throws JSONException {
        this.dark = dark;
        toneNames = names;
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
                case "user": userBand = i; bands[i] = rgba(vars.getString("term-user-bg")); break;
                case "output": bands[i] = rgba(vars.getString("term-band-bg")); break;
                case "diffAdd": bands[i] = Color.parseColor(vars.getString("term-add-bg")); break;
                case "diffRemove": bands[i] = Color.parseColor(vars.getString("term-del-bg")); break;
            }
        }
        background = Color.parseColor(vars.getString("background"));
        popover = Color.parseColor(vars.getString("popover"));
        border = Color.parseColor(vars.getString("border"));
        mark = Color.parseColor(vars.getString("term-mark"));
        faint = Color.parseColor(vars.getString("term-faint"));
        dim = Color.parseColor(vars.getString("term-dim"));
        open = rgba(vars.getString("term-open-wash"));
        press = rgba(vars.getString("term-row-hover"));
    }

    int tone(String name) {
        for (int i = 0; i < toneNames.length; i++) {
            if (toneNames[i].equals(name)) { return tones[i]; }
        }
        return dim;
    }

    private int identity(int hue, int role) {
        int[] palette = identities[role];
        if (palette[hue] == 0) { palette[hue] = TranscriptView.identity(hue, dark ? 1 : 0, role); }
        return palette[hue];
    }

    int name(int hue) { return identity(hue, 0); }
    int wash(int hue) { return identity(hue, 2); }
    int band(int band, int hue) { return band == userBand && hue < 360 ? identity(hue, 1) : bands[band]; }

    private static int rgba(String css) {
        String[] fields = css.substring(4, css.length() - 1).split(" ");
        return Color.argb(Math.round(Float.parseFloat(fields[4]) * 255), Integer.parseInt(fields[0]),
            Integer.parseInt(fields[1]), Integer.parseInt(fields[2]));
    }
}
