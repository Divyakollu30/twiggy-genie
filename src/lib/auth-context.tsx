import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { api, getStoredToken, setStoredToken } from "./api";
import { auth, logOut, signInWithGoogle } from "./firebase";
import type { CartState, UserProfile } from "../shared/types";

interface AuthContextValue {
  user: UserProfile | null;
  cart: CartState | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  register: (payload: {
    email: string;
    password: string;
    display_name?: string;
    preferred_city?: string;
  }) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  refreshCart: () => Promise<void>;
  setCart: (cart: CartState) => void;
  setUser: (user: UserProfile) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartState | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshCart = useCallback(async () => {
    if (!getStoredToken()) {
      setCart(null);
      return;
    }
    try {
      const nextCart = await api.getCart();
      setCart(nextCart);
    } catch {
      setCart(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    let token = getStoredToken();
    if (!token) {
      try {
        await auth.authStateReady();
        if (auth.currentUser) {
          const idToken = await auth.currentUser.getIdToken();
          const res = await api.firebaseLogin(idToken);
          setStoredToken(res.token);
          token = res.token;
          setUser(res.user);
          const nextCart = await api.getCart();
          setCart(nextCart);
          setLoading(false);
          return;
        }
      } catch {
        // ignore passive Firebase session restore failures
      }
      setUser(null);
      setCart(null);
      setLoading(false);
      return;
    }
    try {
      const { user: profile } = await api.me();
      setUser(profile);
      const nextCart = await api.getCart();
      setCart(nextCart);
    } catch {
      setStoredToken(null);
      setUser(null);
      setCart(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const login = useCallback(async (email: string, password: string) => {
    const { user: profile, token } = await api.login({ email, password });
    setStoredToken(token);
    setUser(profile);
    const nextCart = await api.getCart();
    setCart(nextCart);
  }, []);

  const loginWithGoogle = useCallback(async () => {
    const cred = await signInWithGoogle();
    const idToken = await cred.user.getIdToken();
    const { user: profile, token } = await api.firebaseLogin(idToken);
    setStoredToken(token);
    setUser(profile);
    const nextCart = await api.getCart();
    setCart(nextCart);
  }, []);

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      display_name?: string;
      preferred_city?: string;
    }) => {
      const { user: profile, token } = await api.register(payload);
      setStoredToken(token);
      setUser(profile);
      const nextCart = await api.getCart();
      setCart(nextCart);
    },
    [],
  );

  const logout = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setCart(null);
    void logOut().catch(() => {});
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        cart,
        loading,
        login,
        loginWithGoogle,
        register,
        logout,
        refreshUser,
        refreshCart,
        setCart,
        setUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
