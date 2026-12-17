import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isSupportedLanguage } from './i18n/languages';
import { api, setAuthToken } from './services/api';
import type { AuthModeInfo, UserProfile } from './types/kohra';
import { AuthPage, type AuthView } from './pages/AuthPage';
import { DashboardApp } from './pages/DashboardApp';
import { LandingPage } from './pages/LandingPage';

export default function App() {
  const { i18n } = useTranslation();
  const [screen, setScreen] = useState<'landing' | 'auth' | 'dashboard'>('landing');
  const [authView, setAuthView] = useState<AuthView>('login');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<AuthModeInfo | null>(null);

  useEffect(() => {
    api
      .health()
      .then((h) => setAuthMode(h.authMode))
      .catch(() => {});
  }, []);

  const syncUserLanguage = (u: UserProfile) => {
    if (u.preferredLanguage && isSupportedLanguage(u.preferredLanguage)) {
      i18n.changeLanguage(u.preferredLanguage).catch(() => {});
    }
  };

  if (screen === 'auth') {
    return (
      <AuthPage
        initialView={authView}
        authMode={authMode}
        onBackLanding={() => setScreen('landing')}
        onAuthenticated={(u) => {
          syncUserLanguage(u);
          setUser(u);
          setScreen('dashboard');
        }}
      />
    );
  }

  if (screen === 'dashboard' && user) {
    return (
      <DashboardApp
        user={user}
        authMode={authMode}
        onUserUpdated={(updated) => {
          syncUserLanguage(updated);
          setUser(updated);
        }}
        onLogout={() => {
          setAuthToken(null);
          setUser(null);
          setScreen('landing');
        }}
      />
    );
  }

  return (
    <LandingPage
      user={user}
      onNavigateAuth={(view = 'login') => {
        setAuthView(view);
        setScreen('auth');
      }}
      onOpenDashboard={() => {
        if (user) {
          setScreen('dashboard');
        } else {
          setAuthView('login');
          setScreen('auth');
        }
      }}
    />
  );
}
