// Violet for Android — fingerprint / face / screen-lock check.
//
// Two switches (⚙ → Security):
//   • Check before risky actions (on by default): restart, shut down, sleep, lock,
//     turning server mode off, and controlling a computer's screen.
//   • Lock Violet when it opens (off by default).
// Uses the phone's own lock (fingerprint, face, PIN, pattern). A phone with no
// screen lock set up isn't asked (there's nothing to check against).
package com.wentland.violet;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;

final class AppLock {
    interface Result { void done(boolean ok); }

    static final int REQ_CONFIRM = 7;
    private static Result pendingKeyguard;

    static boolean risky(SharedPreferences p) { return p.getBoolean("lockRisky", true); }
    static boolean onOpen(SharedPreferences p) { return p.getBoolean("lockOpen", false); }
    /** Seconds in the background before Violet locks again (0 = right away) */
    static int lockAfter(SharedPreferences p) { return p.getInt("lockAfter", 60); }
    static boolean remember(SharedPreferences p) { return p.getBoolean("lockRemember", true); }
    /** Hide Violet in Recent apps (Android also blocks screenshots when this is on) */
    static boolean hideRecents(SharedPreferences p) { return p.getBoolean("lockHideRecents", false); }
    static String afterLabel(int s) { return s == 0 ? "Right away" : s < 120 ? "After 1 minute" : "After " + (s / 60) + " minutes"; }

    /** True while the fingerprint / PIN prompt is up: leaving for it doesn't count as leaving Violet */
    static boolean busy = false;
    private static final java.util.List<Result> waiters = new java.util.ArrayList<>();
    private static long approvedAt = 0;

    /** Risky actions: no new prompt if you passed one in the last 2 minutes */
    static void confirmRisky(Activity a, SharedPreferences p, String reason, Result r) {
        if (remember(p) && System.currentTimeMillis() - approvedAt < 120000) { r.done(true); return; }
        confirm(a, reason, r);
    }

    static boolean deviceSecure(Context c) {
        KeyguardManager k = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
        return k != null && k.isDeviceSecure();
    }

    /** Ask the phone's lock. Calls back on the main thread. */
    static void confirm(Activity a, String reason, Result done) {
        if (!deviceSecure(a)) { done.done(true); return; }
        if (busy) { waiters.add(done); return; }   // one prompt at a time; others share its answer
        busy = true;
        Result r = ok -> {
            busy = false;
            if (ok) approvedAt = System.currentTimeMillis();
            done.done(ok);
            java.util.List<Result> w = new java.util.ArrayList<>(waiters); waiters.clear();
            for (Result x : w) x.done(ok);
        };
        if (Build.VERSION.SDK_INT >= 28) {
            BiometricPrompt.Builder b = new BiometricPrompt.Builder(a).setTitle("Violet").setSubtitle(reason);
            if (Build.VERSION.SDK_INT >= 30) {
                b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
            } else if (Build.VERSION.SDK_INT == 29) {
                b.setDeviceCredentialAllowed(true);
            } else {
                b.setNegativeButton("Use PIN", a.getMainExecutor(), (d, w) -> keyguard(a, reason, r));
            }
            final boolean[] answered = {false};
            b.build().authenticate(new CancellationSignal(), a.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult res) {
                    if (!answered[0]) { answered[0] = true; r.done(true); }
                }
                @Override public void onAuthenticationError(int code, CharSequence msg) {
                    if (answered[0]) return;
                    answered[0] = true;
                    // No fingerprint/face set up → fall back to PIN/pattern
                    if (code == BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS || code == BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT
                            || code == BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE) keyguard(a, reason, r);
                    else if (code != BiometricPrompt.BIOMETRIC_ERROR_CANCELED || Build.VERSION.SDK_INT >= 29) r.done(false);
                }
            });
            return;
        }
        keyguard(a, reason, r);
    }

    /** Phone PIN / pattern / password screen (Android 8–9, or as a fallback). */
    @SuppressWarnings("deprecation")
    private static void keyguard(Activity a, String reason, Result r) {
        KeyguardManager k = (KeyguardManager) a.getSystemService(Context.KEYGUARD_SERVICE);
        Intent i = k == null ? null : k.createConfirmDeviceCredentialIntent("Violet", reason);
        if (i == null) { r.done(true); return; }
        pendingKeyguard = r;
        a.startActivityForResult(i, REQ_CONFIRM);
    }

    /** From onActivityResult. */
    static void keyguardResult(int resultCode) {
        Result r = pendingKeyguard;
        pendingKeyguard = null;
        if (r != null) r.done(resultCode == Activity.RESULT_OK);
    }
}
