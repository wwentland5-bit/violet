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

    static boolean deviceSecure(Context c) {
        KeyguardManager k = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
        return k != null && k.isDeviceSecure();
    }

    /** Ask the phone's lock. Calls back on the main thread. */
    static void confirm(Activity a, String reason, Result r) {
        if (!deviceSecure(a)) { r.done(true); return; }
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
