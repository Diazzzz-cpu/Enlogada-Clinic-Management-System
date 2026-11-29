import React, { createContext, useState, useEffect, useContext, useRef } from 'react';
import api from '../config/api';
import { clearRevalidationCache } from '../config/revalidationCache';
import { clearAllDrafts } from '../lib/formDraft';
import { toastInfo } from '../lib/toast';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // Whether someone is signed in, for the listener below, which is set up once and would otherwise
  // always read the first render's null.
  const signedIn = useRef(false);
  useEffect(() => { signedIn.current = Boolean(user); }, [user]);

  useEffect(() => {
    const fetchUser = async () => {
      const token = localStorage.getItem('token');
      if (!token) {
        setLoading(false);
        return;
      }
      try {
        const response = await api.get('/auth/me');
        setUser(response.data.data.user);
      } catch {
        localStorage.removeItem('token');
        setUser(null);
      } finally {
        setLoading(false);
      }
    };
    fetchUser();

    // Re-read roles and permissions periodically, and whenever the user comes back to the tab.
    //
    // /auth/me resolves both from the database on every request, so this is what makes the
    // role-permission matrix feel live: a SuperAdmin unticking `billing:process` for Cashier is
    // reflected in that cashier's sidebar within a minute, without them signing out and back in.
    // The API already refuses immediately — this keeps the navigation honest about it, rather
    // than offering a screen whose every request will 403.
    //
    // Silent by design: a failed refresh must not sign anyone out mid-shift. A genuine 401 comes
    // through the auth:unauthorized event below instead.
    const refreshUser = async () => {
      if (document.hidden || !localStorage.getItem('token')) return;
      try {
        const response = await api.get('/auth/me');
        setUser(response.data.data.user);
      } catch {
        /* transient — the interceptor handles a real 401 */
      }
    };
    const refreshTimer = setInterval(refreshUser, 60000);
    document.addEventListener('visibilitychange', refreshUser);

    const handleUnauthorized = () => {
      // [1.151.0] Said once, and only to someone who was signed in: a wrong password is also a 401.
      // Without it, a form being filled in simply became the sign-in page.
      if (signedIn.current) {
        signedIn.current = false;
        toastInfo('You have been signed out. Please sign in again.');
      }
      setUser(null);
    };
    window.addEventListener('auth:unauthorized', handleUnauthorized);
    return () => {
      clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', refreshUser);
      window.removeEventListener('auth:unauthorized', handleUnauthorized);
    };
  }, []);

  // [1.198.0] A role that asks for a second step answers with a ticket instead of a session:
  // { twoStep: { ticket, mode } }. Nothing is stored until the second step is done.
  const startSession = ({ token, user: userData }) => {
    localStorage.setItem('token', token);
    setUser(userData);
    return userData;
  };

  const login = async (email, password) => {
    try {
      const response = await api.post('/auth/login', { email, password });
      const data = response.data.data;
      if (data.twoStep) return { twoStep: data.twoStep };
      return startSession(data);
    } catch (err) {
      throw err.response?.data?.message || 'Login failed';
    }
  };

  /** The code from the app (or a recovery code); the session once it is right. [1.198.0] */
  const verifyTwoStep = async (ticket, code) => {
    try {
      const response = await api.post('/auth/two-step/verify', { ticket, code });
      return startSession(response.data.data);
    } catch (err) {
      throw err.response?.data?.message || 'That code could not be checked. Please try again.';
    }
  };

  /** Setting up: the QR and the key. [1.198.0] */
  const startTwoStepEnrolment = async (ticket) => {
    try {
      return (await api.post('/auth/two-step/enrol', { ticket })).data.data;
    } catch (err) {
      throw err.response?.data?.message || 'Two-step sign-in could not be set up. Please sign in again.';
    }
  };

  /**
   * Setting up, the first code. Resolves to { token, user, recoveryCodes } WITHOUT starting the
   * session: the recovery codes are shown first, and finishTwoStepSession starts it. [1.198.0]
   */
  const confirmTwoStepEnrolment = async (ticket, code) => {
    try {
      return (await api.post('/auth/two-step/enrol/confirm', { ticket, code })).data.data;
    } catch (err) {
      throw err.response?.data?.message || 'That code could not be checked. Please try again.';
    }
  };

  const finishTwoStepSession = (issued) => startSession(issued);

  // Sign-up is two steps now. [1.73.0] This one creates nothing: it returns the ticket that, with
  // the code emailed to the address, finishes the sign-up in verifySignup below.
  const register = async ({ firstName, lastName, email, password, contactNumber, acceptedTerms }) => {
    try {
      const response = await api.post('/auth/register', {
        firstName,
        lastName,
        email,
        password,
        contactNumber,
        acceptedTerms
      });
      return response.data.data; // { ticket, email, expiresInSeconds, resendAfterSeconds }
    } catch (err) {
      throw err.response?.data?.message || 'Registration failed';
    }
  };

  /** The right code creates the account and signs it in, like a login. */
  const verifySignup = async (ticket, code) => {
    try {
      const response = await api.post('/auth/register/verify', { ticket, code });
      const { token, user: userData } = response.data.data;
      localStorage.setItem('token', token);
      setUser(userData);
      return userData;
    } catch (err) {
      throw err.response?.data?.message || 'That code could not be checked. Please try again.';
    }
  };

  /** A fresh code for a sign-up or a reset already under way. Resolves to { resendAfterSeconds }. */
  const resendCode = async (ticket) => {
    try {
      const response = await api.post('/auth/codes/resend', { ticket });
      return response.data.data;
    } catch (err) {
      throw err.response?.data?.message || 'A new code could not be sent. Please try again.';
    }
  };

  // Resolves the same way for every address, real or not: { ticket, message, resendAfterSeconds }.
  const forgotPassword = async (email) => {
    try {
      const response = await api.post('/auth/forgot-password', { email });
      return { ...response.data.data, message: response.data.message };
    } catch (err) {
      throw err.response?.data?.message || 'Could not process the password reset request.';
    }
  };

  const resetPassword = async (ticket, code, newPassword) => {
    try {
      const response = await api.post('/auth/reset-password', { ticket, code, newPassword });
      return { message: response.data.message, email: response.data.data?.email };
    } catch (err) {
      throw err.response?.data?.message || 'Could not reset the password.';
    }
  };

  const googleLogin = async (idToken) => {
    try {
      const response = await api.post('/auth/google', { idToken });
      const data = response.data.data;
      // [1.198.0] Google proves who it is; a staff role that asks for a second step still asks.
      if (data.twoStep) return { twoStep: data.twoStep };
      return startSession(data);
    } catch (err) {
      throw err.response?.data?.message || 'Google login failed';
    }
  };

  const updateProfile = async ({ firstName, lastName, contactNumber }) => {
    try {
      const response = await api.put('/auth/me', { firstName, lastName, contactNumber });
      const updatedUser = response.data.data.user;
      setUser((prev) => ({ ...prev, ...updatedUser }));
      return updatedUser;
    } catch (err) {
      throw err.response?.data?.message || 'Couldn’t update profile';
    }
  };

  const changePassword = async (currentPassword, newPassword) => {
    try {
      const response = await api.put('/auth/change-password', { currentPassword, newPassword });

      // Changing a password now revokes every token issued before it, including the one this
      // request was made with — that is what signs a stolen session out on another device. The
      // server returns a replacement; storing it is what keeps the user who just changed their
      // own password from being logged out one request later.
      const refreshedToken = response.data.data?.token;
      if (refreshedToken) localStorage.setItem('token', refreshedToken);

      return response.data.message;
    } catch (err) {
      throw err.response?.data?.message || 'Couldn’t change password';
    }
  };

  // [1.147.0] A patient moves their sign-in to a new address: a code goes to it, then confirm.
  const startEmailChange = async (newEmail, password) => {
    try {
      const response = await api.post('/auth/email-change', { newEmail, password });
      return response.data.data;
    } catch (err) {
      throw err.response?.data?.message || 'The code could not be sent. Please try again.';
    }
  };

  const confirmEmailChange = async (ticket, code) => {
    try {
      const response = await api.post('/auth/email-change/confirm', { ticket, code });
      const { token, user: changed } = response.data.data || {};
      if (token) localStorage.setItem('token', token);
      if (changed?.email) setUser((prev) => ({ ...prev, email: changed.email }));
      return changed;
    } catch (err) {
      throw err.response?.data?.message || 'That code did not work. Please try again.';
    }
  };

  const logout = () => {
    localStorage.removeItem('token');
    // The revalidation cache holds response bodies — queues, result histories, notifications
    // naming patients. Signing out has to empty it, or the next person at this terminal can
    // revalidate straight into the previous account's data. [1.26.0]
    clearRevalidationCache();
    // [1.173.0] And whatever a form kept across a reload: a doctor's request or an ID photo must not
    // wait in this tab for the next person. An expired session keeps them (the 401 path): the same
    // patient signs back in to finish, and a draft only fills that patient's own profile or visit.
    clearAllDrafts();
    setUser(null);
  };

  // Called after AvatarUpload.jsx uploads/removes a photo — avoids a full /auth/me refetch
  // just to flip one flag.
  const updateAvatarFlag = (hasAvatar) => {
    setUser((prev) => (prev ? { ...prev, hasAvatar } : prev));
  };

  /**
   * SuperAdmin bypasses. Admin does NOT — that single difference is what separates the two roles.
   *
   * This used to bypass for Admin as well, which made the two roles identical to every screen that
   * asked. The API has always enforced the distinction (`authorizePermissions` bypasses only for
   * SuperAdmin), so the disagreement pointed the dangerous way round: the UI offered an Admin
   * controls the server would refuse, which is the exact failure `canSee` in navigation.js was
   * written to avoid — it gets this right, one line and one file away from here.
   *
   * Two rules, matched to the server's:
   *   - a bypass belongs to SuperAdmin alone;
   *   - everyone else, Admin included, is judged on the permissions their account actually holds,
   *     which already carry that role's grants and revokes resolved server-side.
   */
  const hasPermission = (permissionName) => {
    if (!user) return false;
    if (user.roles?.includes('SuperAdmin')) return true;
    return (user.permissions || []).includes(permissionName);
  };

  const hasRole = (...roleNames) => {
    if (!user || !user.roles) return false;
    return user.roles.some(r => roleNames.includes(r));
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, verifyTwoStep, startTwoStepEnrolment, confirmTwoStepEnrolment, finishTwoStepSession, register, verifySignup, resendCode, googleLogin, forgotPassword, resetPassword, updateProfile, changePassword, startEmailChange, confirmEmailChange, updateAvatarFlag, logout, hasPermission, hasRole }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
