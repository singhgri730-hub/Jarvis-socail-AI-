import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';

export interface UserProfileRecord {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
}

interface AuthContextValue {
  user: User | null;
  profile: UserProfileRecord | null;
  authReady: boolean;
  signingIn: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const UID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

function sanitizeProfilePayload(user: User): {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
} {
  const uid = user.uid.slice(0, 128);
  const email = (user.email || '').trim().slice(0, 254);
  const fallbackName = email ? email.split('@')[0] : 'Jarvis User';
  const displayName = (user.displayName || fallbackName).trim().slice(0, 120) || 'Jarvis User';
  const photoURL = user.photoURL ? user.photoURL.trim().slice(0, 512) : undefined;
  return {
    uid,
    displayName,
    email,
    ...(photoURL ? { photoURL } : {}),
  };
}

async function syncUserProfileToFirestore(user: User): Promise<UserProfileRecord> {
  const payload = sanitizeProfilePayload(user);
  if (!UID_PATTERN.test(payload.uid) || !payload.email || !user.emailVerified) {
    return payload;
  }

  const userPath = `users/${payload.uid}`;
  const ref = doc(db, 'users', payload.uid);

  let exists = false;
  try {
    const snap = await getDoc(ref);
    exists = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!exists) {
    try {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, userPath);
    }
  } else {
    try {
      const updateData: Record<string, unknown> = {
        displayName: payload.displayName,
        updatedAt: serverTimestamp(),
      };
      if (payload.photoURL) {
        updateData.photoURL = payload.photoURL;
      }
      await updateDoc(ref, updateData);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }
  }

  return payload;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfileRecord | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          const synced = await syncUserProfileToFirestore(firebaseUser);
          setProfile(synced);
        } catch (err) {
          // Keep user signed in with basic auth info if Firestore quota/rules error occurs
          setProfile(sanitizeProfilePayload(firebaseUser));
          setAuthError(
            err instanceof Error
              ? err.message.includes('Quota exceeded')
                ? 'Firestore daily quota exceeded; signed in using local session.'
                : 'Signed in, but could not sync cloud profile right now.'
              : 'Could not sync profile.'
          );
        }
      } else {
        setProfile(null);
      }
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      if (result.user) {
        const synced = await syncUserProfileToFirestore(result.user);
        setProfile(synced);
      }
      return true;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('Sign-in window was closed before completing.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Browser blocked the Google sign-in popup. Please allow popups and try again.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google sign-in failed. Please try again.');
      }
      return false;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
    setProfile(null);
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        authReady,
        signingIn,
        authError,
        signInWithGoogle,
        signOutUser,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
