package bi.atomic.workerdeck;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.text.Selection;
import android.text.Spannable;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.PopupWindow;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;

import bi.atomic.workerdeck.TranscriptSnapshot.Layout;
import bi.atomic.workerdeck.TranscriptSnapshot.Line;

final class TranscriptMenu {
    private final TranscriptView anchor;
    private final Context context;
    private final float density;
    private long token;
    private String key;
    private int number;
    private int x, y, index;
    private boolean pending;
    private PopupWindow popup;
    private AlertDialog selection;

    TranscriptMenu(TranscriptView anchor, float density) {
        this.anchor = anchor;
        this.context = anchor.getContext();
        this.density = density;
    }

    void reset() {
        token++;
        key = null;
        pending = false;
        if (popup != null) { popup.dismiss(); }
        if (selection != null) { selection.dismiss(); }
    }

    void reshaped(Layout layout) {
        if (key != null && (number >= layout.keys.length || !key.equals(layout.keys[number]))) { reset(); }
    }

    long ask(int number, String key, int index, float x, float y) {
        this.key = key;
        this.number = number;
        pending = true;
        this.index = index;
        this.x = Math.round(x);
        this.y = Math.round(y);
        return ++token;
    }

    private int dp(int value) { return Math.round(value * density); }

    void show(int handle, TerminalPalette colors, JSONObject payload) {
        if (!pending || payload.optLong("token", -1) != token) { return; }
        pending = false;
        if (number != payload.optInt("row", -1) || !key.equals(payload.optString("key", null)) || !payload.has("epoch")) { return; }
        long epoch = payload.optLong("epoch");
        ScrollView scroll = new ScrollView(context);
        LinearLayout list = new LinearLayout(context);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(6), dp(6), dp(6), dp(6));
        scroll.addView(list);
        JSONObject reactions = payload.optJSONObject("react");
        if (reactions != null) {
            reactions(list, colors, handle, epoch, reactions.optJSONArray("picks"), reactions.optJSONObject("target"));
            reactions(list, colors, handle, epoch, reactions.optJSONArray("chips"), null);
            View divider = new View(context);
            divider.setBackgroundColor(colors.press);
            list.addView(divider, -1, dp(1));
        }
        if (payload.has("copy")) {
            list.addView(action(colors, "Copy", () -> copy(payload.optString("copy"))));
        }
        list.addView(action(colors, "Select Text", this::select));
        if (payload.has("background")) {
            list.addView(action(colors, "Run in Background", () -> TranscriptView.background(handle, epoch, payload.optString("background"))));
        }
        present(scroll, colors);
    }

    private void present(ScrollView scroll, TerminalPalette colors) {
        Rect bounds = new Rect();
        anchor.getWindowVisibleDisplayFrame(bounds);
        bounds.inset(dp(8), dp(8));
        if (bounds.isEmpty()) { return; }
        int width = Math.min(dp(248), bounds.width());
        scroll.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(bounds.height(), View.MeasureSpec.AT_MOST));
        int height = scroll.getMeasuredHeight();
        int[] location = new int[2];
        anchor.getLocationOnScreen(location);
        int left = Math.max(bounds.left, Math.min(bounds.right - width, location[0] + x - width / 2));
        int point = location[1] + y;
        int top = point - height - dp(16);
        if (top < bounds.top) { top = Math.min(bounds.bottom - height, point + dp(16)); }
        left -= location[0];
        top -= location[1];
        anchor.getLocationInWindow(location);
        PopupWindow window = new PopupWindow(scroll, width, height, true);
        window.setBackgroundDrawable(surface(colors));
        window.setElevation(dp(10));
        window.setOutsideTouchable(true);
        window.setOnDismissListener(() -> { if (popup == window) { popup = null; } });
        popup = window;
        anchor.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
        window.showAtLocation(anchor, Gravity.TOP | Gravity.LEFT, left + location[0], top + location[1]);
    }

    private GradientDrawable surface(TerminalPalette colors) {
        GradientDrawable surface = rounded(colors.popover, 16);
        surface.setStroke(dp(1), colors.border);
        return surface;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(radius));
        shape.setColor(color);
        return shape;
    }

    private TextView action(TerminalPalette colors, String title, Runnable run) {
        TextView button = new TextView(context);
        button.setGravity(Gravity.CENTER_VERTICAL);
        button.setText(title);
        button.setTextSize(16);
        button.setTextColor(colors.tone("fg"));
        button.setMinHeight(dp(48));
        button.setPadding(dp(14), 0, dp(14), 0);
        button.setFocusable(true);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(colors.press), null, rounded(0xffffffff, 10)));
        long shown = token;
        button.setOnClickListener(view -> {
            if (popup == null || token != shown) { return; }
            popup.dismiss();
            run.run();
        });
        return button;
    }

    private void reactions(LinearLayout list, TerminalPalette colors, int handle, long epoch, JSONArray entries, JSONObject shared) {
        if (entries == null) { return; }
        LinearLayout strip = null;
        for (int i = 0; i < entries.length(); i++) {
            JSONObject entry = entries.optJSONObject(i);
            if (entry == null) { continue; }
            JSONObject target = shared == null ? entry.optJSONObject("target") : shared;
            if (target == null) { continue; }
            if (i % 4 == 0 || strip == null) {
                strip = new LinearLayout(context);
                strip.setWeightSum(4);
                list.addView(strip);
            }
            String emoji = entry.optString("emoji");
            boolean mine = entry.optBoolean("mine");
            String count = entry.has("count") ? " " + entry.optInt("count") : "";
            String label = emoji.replace('_', ' ');
            TextView button = action(colors, entry.optString("glyph") + "\uFE0E" + count,
                () -> TranscriptView.react(handle, epoch, target.optString("kind"), target.optString("id"), emoji));
            button.setContentDescription((mine ? "Remove " : "React with ") + label + count);
            button.setGravity(Gravity.CENTER);
            button.setPadding(0, 0, 0, 0);
            button.setTextSize(shared == null ? 16 : 24);
            button.setTextColor(colors.tone(entry.optString("tone")));
            button.setSelected(mine);
            if (mine) { button.setBackground(new RippleDrawable(ColorStateList.valueOf(colors.press), rounded(colors.open, 10), null)); }
            strip.addView(button, new LinearLayout.LayoutParams(0, -2, 1));
        }
    }

    private void copy(String text) {
        ClipboardManager clipboard = context.getSystemService(ClipboardManager.class);
        if (clipboard != null) { clipboard.setPrimaryClip(ClipData.newPlainText("Transcript", text)); }
    }

    private void select() {
        Line[] row = anchor.selectionLines(number, key);
        if (row == null || row.length == 0) { return; }
        int pressed = Math.min(index, row.length - 1);
        StringBuilder text = new StringBuilder();
        int start = 0;
        for (int i = 0; i < row.length; i++) {
            if (i > 0) { text.append('\n'); }
            if (i == pressed) { start = text.length(); }
            text.append(row[i].text);
        }
        TextView body = new TextView(context);
        body.setTypeface(Typeface.MONOSPACE);
        body.setTextSize(14);
        body.setTextIsSelectable(true);
        body.setPadding(dp(20), dp(12), dp(20), dp(12));
        body.setText(text, TextView.BufferType.SPANNABLE);
        ScrollView scroll = new ScrollView(context);
        scroll.addView(body);
        AlertDialog dialog = new AlertDialog.Builder(context).setTitle("Select Text").setView(scroll)
            .setNegativeButton("Done", null)
            .setPositiveButton("Copy", (d, which) -> {
                int a = body.getSelectionStart(), b = body.getSelectionEnd();
                if (a >= 0 && b >= 0 && a != b) { copy(text.substring(Math.min(a, b), Math.max(a, b))); }
            }).create();
        dialog.setOnDismissListener(d -> { if (selection == dialog) { selection = null; } });
        selection = dialog;
        dialog.show();
        int from = row[pressed].text.isEmpty() ? 0 : start;
        int to = row[pressed].text.isEmpty() ? text.length() : start + row[pressed].text.length();
        body.post(() -> {
            if (selection != dialog) { return; }
            body.requestFocus();
            Selection.setSelection((Spannable) body.getText(), from, to);
            android.text.Layout layout = body.getLayout();
            if (layout != null) { scroll.scrollTo(0, layout.getLineTop(layout.getLineForOffset(from)) - scroll.getHeight() / 3); }
        });
    }
}
