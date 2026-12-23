import { AlertCircle, ArrowRight, Loader2, Lock, Workflow } from 'lucide-react';
import React from 'react';
import { useAuth } from '../context/AuthContext';

interface SignInScreenProps {
  onContinueLocal: () => void;
  isModal?: boolean;
  onClose?: () => void;
}

export function SignInScreen({ onContinueLocal, isModal = false, onClose }: SignInScreenProps) {
  const { signingIn, authError, signInWithGoogle, clearAuthError } = useAuth();

  const handleGoogleSignIn = async () => {
    const ok = await signInWithGoogle();
    if (ok && onClose) {
      onClose();
    }
  };

  const card = (
    <div className="w-full max-w-md rounded-2xl border border-[#243047] bg-[#121826] p-7 sm:p-8 shadow-2xl space-y-6">
      <div className="space-y-2.5">
        <div className="w-10 h-10 rounded-xl bg-[#F97316]/15 border border-[#F97316]/30 flex items-center justify-center text-[#F97316]">
          <Workflow className="w-5 h-5" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold tracking-tight text-[#F1F5F9]" style={{ textWrap: 'balance' }}>
          Sign in to Jarvis Social AI
        </h1>
        <p className="text-xs sm:text-sm text-[#94A3B8] leading-relaxed">
          Authenticate with your Google account to manage autonomous AI workflows, execution logs, and encrypted integration credentials.
        </p>
      </div>

      {authError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-lg bg-[#7F1D1D]/25 border border-[#991B1B] text-xs text-[#FCA5A5]"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="flex-1 space-y-1">
            <p>{authError}</p>
            <button
              type="button"
              onClick={clearAuthError}
              className="text-[11px] underline hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="space-y-3">
        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={signingIn}
          className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-white text-sm font-semibold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60"
        >
          {signingIn ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.48-1.71 4.35-5.27 4.35-3.17 0-5.76-2.62-5.76-5.85s2.59-5.85 5.76-5.85c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 4.21 14.7 3.25 12.17 3.25c-4.96 0-8.98 4.02-8.98 8.98s4.02 8.98 8.98 8.98c5.18 0 8.62-3.64 8.62-8.77 0-.59-.06-1.04-.14-1.34z"
              />
            </svg>
          )}
          <span>{signingIn ? 'Signing in with Google...' : 'Continue with Google'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (isModal && onClose) {
              onClose();
            } else {
              onContinueLocal();
            }
          }}
          className="w-full min-h-[44px] px-4 py-2.5 rounded-lg border border-[#243047] bg-[#141C2E] hover:bg-[#1E293B] text-[#CBD5E1] hover:text-white text-xs sm:text-sm font-medium flex items-center justify-center gap-2 transition-colors"
        >
          <span>{isModal ? 'Cancel' : 'Continue in Local Studio Mode'}</span>
          {!isModal && <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />}
        </button>
      </div>

      <div className="pt-4 border-t border-[#1E293B] flex items-center gap-2 text-[11px] text-[#64748B]">
        <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Google OAuth popup authentication · Private user profile isolation</span>
      </div>
    </div>
  );

  if (isModal) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sign in to Jarvis Social AI"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && onClose) onClose();
        }}
      >
        {card}
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-[#0B101B] canvas-grid p-4">
      {card}
    </div>
  );
}
