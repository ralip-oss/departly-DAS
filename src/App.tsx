/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { onAuthStateChanged } from 'firebase/auth';
import {
  TripEvent,
  TripAttendee,
  UserProfile,
  TimeOfDay,
  NotificationItem,
  ToastMessage,
  ThemeMode,
} from './types';
import {
  INITIAL_USER_PROFILE,
  INITIAL_TRIPS,
  INITIAL_NOTIFICATIONS,
} from './mockData';
import {
  auth,
  deleteTripFromFirestore,
  ensureUserProfileForGoogleUser,
  loadUserProfileFromFirestore,
  logoutFirebaseUser,
  saveTripToFirestore,
  subscribeUserTrips,
  updateTripFieldsInFirestore,
  updateUserProfileInFirestore,
} from './firebase';
import {
  initGmailAuth,
  connectGmailWithGoogle,
  clearGmailAccessToken,
  getGmailAccessToken,
  getConnectedGmailEmail,
  extractValidRecipients,
  canSendLateWarningForTrip,
  sendGmailLateWarning,
} from './services/gmailService';
import { computeTripLiveEta } from './utils/etaCalculator';
import { SplashScreen } from './screens/SplashScreen';
import { AuthScreen } from './screens/AuthScreen';
import { OnboardingScreen } from './screens/OnboardingScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { TripListScreen } from './screens/TripListScreen';
import { TripDetailModal } from './screens/TripDetailModal';
import { TripCreationScreen } from './screens/TripCreationScreen';
import { SearchScreen } from './screens/SearchScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { ProfileSettingsScreen } from './screens/ProfileSettingsScreen';
import { LiveMapScreen } from './screens/LiveMapScreen';
import { Navigation, NavTab } from './components/Navigation';
import { VoiceAIDispatchHUD } from './components/VoiceAIDispatchHUD';
import { ToastContainer } from './components/UIComponents';
import {
  EmptyStateView,
  LoadingStateView,
  ErrorStateView,
} from './components/StateViews';

// Provisioned Google Maps API Key
const GOOGLE_MAPS_API_KEY =
  import.meta.env.VITE_GOOGLE_MAPS_API_KEY ||
  'AIzaSyC2Xf1uEQW-AeXj83Yhtaiw_lYWP83uZ3c';

export default function App() {
  // App flow stage: 'splash' | 'auth' | 'onboarding' | 'app'
  const [appStage, setAppStage] = useState<'splash' | 'auth' | 'onboarding' | 'app'>('splash');
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [authUid, setAuthUid] = useState<string | null>(null);
  const appStageRef = useRef(appStage);
  appStageRef.current = appStage;

  // Navigation tab
  const [currentTab, setCurrentTab] = useState<NavTab>('dashboard');

  // User Profile: Default Guest Account
  const [profile, setProfile] = useState<UserProfile>(INITIAL_USER_PROFILE);

  // Trips data: starts empty as requested
  const [trips, setTrips] = useState<TripEvent[]>(INITIAL_TRIPS);

  // Notifications
  const [notifications, setNotifications] = useState<NotificationItem[]>(
    INITIAL_NOTIFICATIONS
  );

  // Active Modals & Overlays
  const [selectedTrip, setSelectedTrip] = useState<TripEvent | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [isVoiceHUDOpen, setIsVoiceHUDOpen] = useState(false);
  const [voiceHUDTargetTrip, setVoiceHUDTargetTrip] = useState<TripEvent | null>(null);
  const [isNewTripOpen, setIsNewTripOpen] = useState(false);

  // Demo state switcher ('none' | 'empty' | 'loading' | 'error')
  const [demoState, setDemoState] = useState<'none' | 'empty' | 'loading' | 'error'>('none');

  // Time of Day (Morning, Afternoon, Evening)
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>('afternoon');

  // Toasts
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Maps Quota Exceeded flag (Client-Side Quota Defense)
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  // Gmail OAuth in-memory state (access token itself never leaves gmailService.ts memory)
  const [gmailConnectedEmail, setGmailConnectedEmail] = useState<string | null>(() =>
    getConnectedGmailEmail()
  );
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailError, setGmailError] = useState<string | null>(null);
  const sendingTripsRef = useRef<Set<string>>(new Set());
  const autoAttemptedDelayRef = useRef<Map<string, number>>(new Map());
  const authUidRef = useRef<string | null>(authUid);
  authUidRef.current = authUid;

  useEffect(() => {
    const handleQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
  }, []);

  useEffect(() => {
    const unsubscribeGmail = initGmailAuth(
      () => {
        setGmailConnectedEmail(getConnectedGmailEmail());
      },
      () => {
        setGmailConnectedEmail(null);
      }
    );
    return () => unsubscribeGmail();
  }, []);

  // Listen to Firebase Authentication state & load persisted profile
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        setAuthUid(firebaseUser.uid);
        try {
          const loaded = await loadUserProfileFromFirestore(firebaseUser.uid);
          if (loaded) {
            setProfile((prev) => ({
              ...prev,
              ...loaded,
            }));
          }
          // If returning with an active persisted session on splash, go straight to app
          if (appStageRef.current === 'splash') {
            setAppStage('app');
          }
        } catch (err) {
          console.error('Failed to restore user profile:', err);
        }
      } else {
        setAuthUid(null);
      }
    });
    return () => unsubscribe();
  }, []);

  // Subscribe to user's Firestore trips when authenticated
  useEffect(() => {
    if (!authUid) return;
    const unsubscribe = subscribeUserTrips(authUid, (cloudTrips) => {
      setTrips(cloudTrips);
    });
    return () => unsubscribe();
  }, [authUid]);

  // Real life live clock updating every second
  const [currentTime, setCurrentTime] = useState(new Date());
  const currentTimeRef = useRef<Date>(currentTime);
  currentTimeRef.current = currentTime;

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Adaptive Theme calculation: Light from 8h to 18h, Dark from 18h to 8h based on real clock
  const resolveTheme = (mode: ThemeMode, date: Date): 'light' | 'dark' => {
    if (mode === 'light') return 'light';
    if (mode === 'dark') return 'dark';
    const hour = date.getHours();
    return hour >= 8 && hour < 18 ? 'light' : 'dark';
  };

  const resolvedTheme = resolveTheme(profile.themeMode, currentTime);

  // Apply dark / light theme to documentElement
  useEffect(() => {
    const root = document.documentElement;
    if (resolvedTheme === 'dark') {
      root.classList.add('dark');
      root.classList.remove('light');
    } else {
      root.classList.add('light');
      root.classList.remove('dark');
    }
  }, [resolvedTheme]);

  // Toast trigger helper
  const addToast = (
    title: string,
    description?: string,
    type: 'success' | 'info' | 'warning' | 'error' = 'info',
    undoAction?: () => void
  ) => {
    const newToast: ToastMessage = {
      id: `toast-${Date.now()}`,
      title,
      description,
      type,
      undoAction,
    };
    setToasts((prev) => [newToast, ...prev].slice(0, 4));

    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== newToast.id));
    }, 4500);
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Toggle Theme: cycles Light -> Dark -> Adaptive with ZERO toast notification on screen
  const handleToggleTheme = () => {
    setProfile((prev) => {
      const nextMode: ThemeMode =
        prev.themeMode === 'light'
          ? 'dark'
          : prev.themeMode === 'dark'
          ? 'adaptive'
          : 'light';
      return { ...prev, themeMode: nextMode };
    });
    // No toast displayed here, as requested by user!
  };

  // Handler: Mark Trip as Departed
  const handleMarkDeparted = (tripId: string) => {
    const target = trips.find((t) => t.id === tripId);
    setTrips((prev) =>
      prev.map((t) =>
        t.id === tripId
          ? { ...t, status: 'completed' as const }
          : t
      )
    );
    if (authUid) {
      updateTripFieldsInFirestore(authUid, tripId, { status: 'completed' }).catch(console.error);
    }

    addToast(
      'Partida Confirmada',
      `Iniciou a deslocação para ${target?.destinationAddress || 'o compromisso'}. Janela de segurança respeitada.`,
      'success',
      () => {
        setTrips((prev) =>
          prev.map((t) => (t.id === tripId ? { ...t, status: 'upcoming' as const } : t))
        );
        if (authUid) {
          updateTripFieldsInFirestore(authUid, tripId, { status: 'upcoming' }).catch(console.error);
        }
      }
    );
  };

  // Handler: Simulate unexpected traffic incident
  const handleSimulateTrafficIncident = () => {
    const active = trips.find((t) => t.status === 'upcoming') || trips[0];
    if (!active) {
      addToast(
        profile.language === 'en' ? 'No Active Trips' : 'Sem Trajetos Ativos',
        profile.language === 'en'
          ? 'Add a trip first to simulate real-time traffic telemetry.'
          : 'Crie primeiro um trajeto para simular telemetria de trânsito em tempo real.',
        'info'
      );
      setIsNewTripOpen(true);
      return;
    }

    setTrips((prev) =>
      prev.map((t) =>
        t.id === active.id
          ? {
              ...t,
              trafficCondition: 'heavy' as const,
              delayOffsetMin: 14,
              notes: 'Incidente grave reportado no Eixo Norte-Sul (+14m retenção)',
            }
          : t
      )
    );
    if (authUid) {
      updateTripFieldsInFirestore(authUid, active.id, {
        trafficCondition: 'heavy',
        delayOffsetMin: 14,
        notes: 'Incidente grave reportado no Eixo Norte-Sul (+14m retenção)',
      }).catch(console.error);
    }

    addToast(
      'Alerta: Retenção Severa Detetada (+14m)',
      'O tráfego aumentou abruptamente. O assistente de voz sugere avisar os clientes com nova previsão de chegada.',
      'warning'
    );

    setTimeout(() => {
      setVoiceHUDTargetTrip(active);
      setIsVoiceHUDOpen(true);
    }, 600);
  };

  // Handler: Create New Trip
  const handleCreateTrip = (newTrip: TripEvent) => {
    setTrips((prev) => [newTrip, ...prev]);
    if (authUid) {
      saveTripToFirestore(authUid, newTrip).catch(console.error);
    }

    const newNotif: NotificationItem = {
      id: `notif-${Date.now()}`,
      timestamp: 'Agora',
      dateGroup: 'Hoje',
      title: 'Novo Bloco de Deslocação Injetado',
      message: `O Departly bloqueou o período ${newTrip.departureTime} – ${newTrip.scheduledTime} no Google Calendar para a reunião "${newTrip.title}".`,
      type: 'success',
      read: false,
      tripId: newTrip.id,
    };
    setNotifications((prev) => [newNotif, ...prev]);

    addToast(
      'Trajeto & Bloco Injetados com Sucesso',
      `Hora ideal de saída calculada para as ${newTrip.departureTime} com +${newTrip.smartBufferMin}m de margem.`,
      'success'
    );
  };

  // Handler: Delete Trip
  const handleDeleteTrip = (tripId: string) => {
    setTrips((prev) => prev.filter((t) => t.id !== tripId));
    if (authUid) {
      deleteTripFromFirestore(authUid, tripId).catch(console.error);
    }
    if (selectedTrip?.id === tripId) {
      setSelectedTrip(null);
      setIsDetailOpen(false);
    }
    addToast(
      profile.language === 'en' ? 'Trip Deleted' : 'Trajeto Eliminado',
      profile.language === 'en'
        ? 'The trip and its calendar block reservation have been removed.'
        : 'O trajeto e o respetivo bloco do calendário foram removidos.',
      'info'
    );
  };

  // Handler: Update smart buffer for a specific trip
  const handleUpdateBuffer = (tripId: string, newBuffer: number) => {
    let calculatedDepForCloud: string | undefined;
    setTrips((prev) =>
      prev.map((t) => {
        if (t.id === tripId) {
          const [h, m] = t.scheduledTime.split(':').map(Number);
          const totalMin = h * 60 + m;
          const depMin = totalMin - (t.travelTimeMin + newBuffer);
          const depH = Math.floor((depMin + 1440) % 1440 / 60);
          const depM = (depMin + 1440) % 60;
          const calculatedDeparture = `${String(depH).padStart(2, '0')}:${String(depM).padStart(2, '0')}`;
          calculatedDepForCloud = calculatedDeparture;
          return {
            ...t,
            smartBufferMin: newBuffer,
            departureTime: calculatedDeparture,
          };
        }
        return t;
      })
    );
    if (authUid && calculatedDepForCloud) {
      updateTripFieldsInFirestore(authUid, tripId, {
        smartBufferMin: newBuffer,
        departureTime: calculatedDepForCloud,
      }).catch(console.error);
    }

    addToast(
      'Margem Atualizada',
      `Nova hora de partida recalculada para garantir +${newBuffer} minutos de antecipação.`,
      'info'
    );
  };

  // Handler: Connect Google account for Gmail sending (strictly in-memory access token)
  const handleConnectGmail = async () => {
    setGmailConnecting(true);
    setGmailError(null);
    try {
      const { user, gmailAddress } = await connectGmailWithGoogle();
      const ensuredProfile = await ensureUserProfileForGoogleUser(user, profile);
      setAuthUid(user.uid);
      setProfile((prev) => ({
        ...prev,
        ...ensuredProfile,
        uid: user.uid,
        email: ensuredProfile.email || gmailAddress || prev.email,
      }));
      setGmailConnectedEmail(gmailAddress);
      autoAttemptedDelayRef.current.clear();

      setTrips((prev) =>
        prev.map((tr) =>
          tr.lastEmailError && tr.lastEmailError.includes('Google')
            ? { ...tr, lastEmailError: '' }
            : tr
        )
      );

      addToast(
        profile.language === 'en' ? 'Gmail Connected' : 'Gmail Ligado',
        profile.language === 'en'
          ? `Ready to send warnings from ${gmailAddress}.`
          : `Pronto para enviar avisos através de ${gmailAddress}.`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setGmailError(msg);
      throw err;
    } finally {
      setGmailConnecting(false);
    }
  };

  const handleDisconnectGmail = () => {
    clearGmailAccessToken();
    setGmailConnectedEmail(null);
    setGmailError(null);
  };

  // Handler: Update recipients/attendees (including nicknames) for a trip
  const handleUpdateAttendees = (tripId: string, attendees: TripAttendee[]) => {
    const firstLabel = attendees[0]?.nickname || attendees[0]?.name;
    const hasEmails = extractValidRecipients(attendees).length > 0;
    if (hasEmails) {
      autoAttemptedDelayRef.current.delete(tripId);
    }

    setTrips((prev) =>
      prev.map((tr) =>
        tr.id === tripId
          ? {
              ...tr,
              attendees,
              clientName: firstLabel || tr.clientName,
              ...(hasEmails && tr.lastEmailError?.includes('destinatário')
                ? { lastEmailError: '' }
                : {}),
            }
          : tr
      )
    );

    if (authUid) {
      updateTripFieldsInFirestore(authUid, tripId, {
        attendees,
        ...(firstLabel ? { clientName: firstLabel } : {}),
        ...(hasEmails ? { lastEmailError: '' } : {}),
      }).catch(console.error);
    }
  };

  // Handler: Toggle automatic Aviso IA sending for a trip
  const handleToggleAutoAiWarning = (tripId: string, enabled: boolean) => {
    autoAttemptedDelayRef.current.delete(tripId);
    setTrips((prev) =>
      prev.map((tr) =>
        tr.id === tripId
          ? {
              ...tr,
              autoAiWarningEnabled: enabled,
              lastEmailError: '',
            }
          : tr
      )
    );

    if (authUid) {
      updateTripFieldsInFirestore(authUid, tripId, {
        autoAiWarningEnabled: enabled,
        lastEmailError: '',
      }).catch(console.error);
    }
  };

  // Core Gmail late warning dispatcher (called after explicit user confirmation or when user has armed Auto Aviso IA)
  const executeTripLateWarning = async (params: {
    trip: TripEvent;
    customSubject?: string;
    customBody?: string;
    enableAutoWarning?: boolean;
    voiceDelayMin?: number;
    reason?: string;
    targetRecipients?: TripAttendee[];
  }) => {
    const {
      trip,
      customSubject,
      customBody,
      enableAutoWarning,
      voiceDelayMin,
      reason,
      targetRecipients,
    } = params;
    if (sendingTripsRef.current.has(trip.id)) {
      throw new Error('Envio em curso para esta viagem.');
    }

    sendingTripsRef.current.add(trip.id);
    const now = currentTimeRef.current;
    const { etaStr: liveEtaStr, delayMin: liveDelayMin } = computeTripLiveEta(trip, now);

    const effectiveEtaStr = (() => {
      if (voiceDelayMin !== undefined && voiceDelayMin > 0) {
        const [h, m] = (trip.scheduledTime || '').split(':').map(Number);
        if (!isNaN(h) && !isNaN(m)) {
          const totalMins = (h * 60 + m + Math.round(voiceDelayMin)) % 1440;
          return `${String(Math.floor(totalMins / 60)).padStart(2, '0')}:${String(
            totalMins % 60
          ).padStart(2, '0')}`;
        }
      }
      return liveEtaStr;
    })();

    try {
      if (enableAutoWarning !== undefined && enableAutoWarning !== trip.autoAiWarningEnabled) {
        setTrips((prev) =>
          prev.map((tr) =>
            tr.id === trip.id ? { ...tr, autoAiWarningEnabled: enableAutoWarning } : tr
          )
        );
        if (authUidRef.current) {
          updateTripFieldsInFirestore(authUidRef.current, trip.id, {
            autoAiWarningEnabled: enableAutoWarning,
          }).catch(console.error);
        }
      }

      const result = await sendGmailLateWarning({
        trip,
        etaStr: effectiveEtaStr,
        delayMin: liveDelayMin,
        senderName: profile.name,
        currentTime: now,
        customSubject,
        customBody,
        voiceDelayMin,
        reason,
        targetRecipients,
      });

      autoAttemptedDelayRef.current.delete(trip.id);

      setTrips((prev) =>
        prev.map((tr) =>
          tr.id === trip.id
            ? {
                ...tr,
                lastEmailSentAt: result.sentAt,
                lastNotifiedDelayMin: result.delayMin,
                lastEmailError: '',
                lastEmailRecipientCount: result.recipientCount,
              }
            : tr
        )
      );

      if (authUidRef.current) {
        updateTripFieldsInFirestore(authUidRef.current, trip.id, {
          lastEmailSentAt: result.sentAt,
          lastNotifiedDelayMin: result.delayMin,
          lastEmailError: '',
          lastEmailRecipientCount: result.recipientCount,
        }).catch(console.error);
      }

      const newNotif: NotificationItem = {
        id: `notif-${Date.now()}`,
        timestamp: result.sentAt,
        dateGroup: 'Hoje',
        title: `Email enviado às ${result.sentAt}`,
        message: `Aviso de atraso (+${result.delayMin} min, ETA às ${effectiveEtaStr}) enviado via Gmail para ${result.recipientCount} destinatário(s) de "${trip.title}".`,
        type: 'info',
        read: false,
        tripId: trip.id,
      };
      setNotifications((prev) => [newNotif, ...prev]);

      addToast(
        `Email enviado às ${result.sentAt}`,
        `Aviso de atraso (+${result.delayMin} min) enviado para ${result.recipientCount} destinatário(s).`,
        'success'
      );

      return {
        sentAt: result.sentAt,
        delayMin: result.delayMin,
        recipientCount: result.recipientCount,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setGmailConnectedEmail(getConnectedGmailEmail());
      const effectiveDelayMin = voiceDelayMin !== undefined ? voiceDelayMin : liveDelayMin;
      autoAttemptedDelayRef.current.set(trip.id, effectiveDelayMin);

      setTrips((prev) =>
        prev.map((tr) => (tr.id === trip.id ? { ...tr, lastEmailError: msg } : tr))
      );

      if (authUidRef.current) {
        updateTripFieldsInFirestore(authUidRef.current, trip.id, {
          lastEmailError: msg,
        }).catch(console.error);
      }

      addToast(
        profile.language === 'en' ? 'Failed to Send Gmail' : 'Erro ao enviar email Gmail',
        msg,
        'error'
      );

      throw err;
    } finally {
      sendingTripsRef.current.delete(trip.id);
    }
  };

  // Automatic Aviso IA Watcher: sends once per trip when ETA passes meeting time,
  // and re-sends an update only if delay grows by >= 10 minutes.
  useEffect(() => {
    for (const trip of trips) {
      if (!trip.autoAiWarningEnabled || trip.status === 'completed') continue;

      const { delayMin, isLateByEta } = computeTripLiveEta(trip, currentTime);
      if (!isLateByEta) continue;

      const check = canSendLateWarningForTrip(trip, delayMin);
      if (!check.allowed) continue;

      if (sendingTripsRef.current.has(trip.id)) continue;
      if (autoAttemptedDelayRef.current.get(trip.id) === delayMin) continue;

      const validRecipients = extractValidRecipients(trip.attendees);
      if (validRecipients.length === 0) {
        const errMsg = 'Aviso IA: adicione pelo menos um email de destinatário válido.';
        autoAttemptedDelayRef.current.set(trip.id, delayMin);
        if (trip.lastEmailError !== errMsg) {
          setTrips((prev) =>
            prev.map((tr) => (tr.id === trip.id ? { ...tr, lastEmailError: errMsg } : tr))
          );
          if (authUidRef.current) {
            updateTripFieldsInFirestore(authUidRef.current, trip.id, {
              lastEmailError: errMsg,
            }).catch(console.error);
          }
        }
        continue;
      }

      if (!getGmailAccessToken()) {
        const errMsg =
          'Sessão Gmail não ligada. Inicie sessão com o Google para enviar o Aviso IA.';
        autoAttemptedDelayRef.current.set(trip.id, delayMin);
        if (trip.lastEmailError !== errMsg) {
          setTrips((prev) =>
            prev.map((tr) => (tr.id === trip.id ? { ...tr, lastEmailError: errMsg } : tr))
          );
          if (authUidRef.current) {
            updateTripFieldsInFirestore(authUidRef.current, trip.id, {
              lastEmailError: errMsg,
            }).catch(console.error);
          }
        }
        continue;
      }

      void executeTripLateWarning({ trip }).catch(() => {
        // Error state & toast handled inside executeTripLateWarning
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trips, currentTime, gmailConnectedEmail, profile.name]);

  // Stage 1: Splash Screen
  if (appStage === 'splash') {
    return (
      <SplashScreen
        language={profile.language}
        onCreateAccount={() => {
          setAuthMode('register');
          setAppStage('auth');
        }}
        onLogin={() => {
          setAuthMode('login');
          setAppStage('auth');
        }}
      />
    );
  }

  // Stage 1.5: Account Creation / Login Screen (Firebase Auth + Firestore)
  if (appStage === 'auth') {
    return (
      <AuthScreen
        initialMode={authMode}
        baseProfile={profile}
        language={profile.language}
        onBack={() => setAppStage('splash')}
        onAuthSuccess={(signedInProfile, isNewAccount) => {
          setProfile((prev) => ({ ...prev, ...signedInProfile }));
          if (signedInProfile.uid) {
            setAuthUid(signedInProfile.uid);
          }
          if (isNewAccount) {
            setAppStage('onboarding');
          } else {
            setAppStage('app');
          }
        }}
      />
    );
  }

  // Stage 2: Onboarding in 3 steps
  if (appStage === 'onboarding') {
    return (
      <OnboardingScreen
        initialProfile={{ ...profile, theme: resolvedTheme }}
        onComplete={(updated) => {
          setProfile((p) => ({ ...p, ...updated }));
          if (authUid) {
            updateUserProfileInFirestore(authUid, {
              defaultBufferMin: updated.defaultBufferMin,
              primaryTransitMode: updated.primaryTransitMode,
            }).catch(console.error);
          }
          setAppStage('app');
          addToast(
            'Configuração Concluída',
            'O Departly está ativo e pronto para adicionar as suas deslocações.',
            'success'
          );
        }}
        onSkip={() => setAppStage('app')}
      />
    );
  }

  // Stage 3: Phone-First Centered Application wrapped in Google Maps APIProvider
  return (
    <APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={['places', 'routes', 'geometry', 'marker']}>
      <div className="min-h-screen w-full bg-slate-100/70 dark:bg-[#030712] flex items-center justify-center p-0 sm:py-6 sm:px-4 antialiased transition-colors duration-200">
        {/* Phone Shell / Device Frame Container */}
        <div className="w-full max-w-[440px] min-h-screen sm:min-h-[844px] bg-[#F5F7FB] dark:bg-[#070D18] text-[#0F172A] dark:text-[#F8FAFC] flex flex-col relative sm:rounded-[36px] sm:shadow-2xl sm:border sm:border-slate-200/80 sm:dark:border-slate-800/80 overflow-hidden transition-colors duration-200">
          
          {/* Quota Exceeded Sticky Notice if triggered */}
          {mapsQuotaExceeded && (
            <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-3.5 py-2 text-xs text-center sticky top-0 z-50 shadow-sm">
              <span>
                Google Maps Platform quota reached. If you are the app owner, visit{' '}
                <a
                  href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-semibold text-amber-950 hover:text-amber-800"
                >
                  maps developer site
                </a>{' '}
                for instructions to update your account.
              </span>
            </div>
          )}

          {/* Phone Top Header with Theme Switcher, Brand & Notifications */}
          <Navigation
            currentTab={currentTab}
            onTabChange={(tab) => {
              setCurrentTab(tab);
              setDemoState('none');
            }}
            onOpenVoiceHUD={() => {
              const active = trips.find((t) => t.status === 'upcoming') || trips[0];
              setVoiceHUDTargetTrip(active || null);
              setIsVoiceHUDOpen(true);
            }}
            onOpenNewTrip={() => setIsNewTripOpen(true)}
            unreadNotificationsCount={notifications.filter((n) => !n.read).length}
            timeOfDay={timeOfDay}
            theme={resolvedTheme}
            themeMode={profile.themeMode}
            language={profile.language}
            currentTime={currentTime}
            onToggleTheme={handleToggleTheme}
          />

          {/* Scrollable Phone Screen Content Area */}
          <main className="flex-1 overflow-y-auto px-4 py-4 pb-28">
            {/* DEMO STATE OVERRIDES */}
            {demoState === 'loading' && <LoadingStateView />}

            {demoState === 'empty' && (
              <EmptyStateView
                onAddTrip={() => setIsNewTripOpen(true)}
              />
            )}

            {demoState === 'error' && (
              <ErrorStateView onRetry={() => setDemoState('none')} />
            )}

            {/* NORMAL ACTIVE TABS */}
            {demoState === 'none' && (
              <>
                {currentTab === 'dashboard' && (
                  <DashboardScreen
                    profile={{ ...profile, theme: resolvedTheme }}
                    trips={trips}
                    timeOfDay={timeOfDay}
                    onSelectTrip={(trip) => {
                      setSelectedTrip(trip);
                      setIsDetailOpen(true);
                    }}
                    onOpenVoiceHUD={(trip) => {
                      setVoiceHUDTargetTrip(trip || trips[0] || null);
                      setIsVoiceHUDOpen(true);
                    }}
                    onOpenNewTrip={() => setIsNewTripOpen(true)}
                    onMarkDeparted={handleMarkDeparted}
                    onSimulateTrafficIncident={handleSimulateTrafficIncident}
                    onDeleteTrip={handleDeleteTrip}
                    currentTime={currentTime}
                  />
                )}

                {currentTab === 'trips' && (
                  <TripListScreen
                    trips={trips}
                    onSelectTrip={(trip) => {
                      setSelectedTrip(trip);
                      setIsDetailOpen(true);
                    }}
                    onOpenVoiceHUD={(trip) => {
                      setVoiceHUDTargetTrip(trip);
                      setIsVoiceHUDOpen(true);
                    }}
                    onOpenNewTrip={() => setIsNewTripOpen(true)}
                    onMarkDeparted={handleMarkDeparted}
                    onDeleteTrip={handleDeleteTrip}
                    language={profile.language}
                  />
                )}

                {currentTab === 'search' && (
                  <SearchScreen
                    trips={trips}
                    onSelectTrip={(trip) => {
                      setSelectedTrip(trip);
                      setIsDetailOpen(true);
                    }}
                    onOpenVoiceHUD={(trip) => {
                      setVoiceHUDTargetTrip(trip);
                      setIsVoiceHUDOpen(true);
                    }}
                    language={profile.language}
                  />
                )}

                {currentTab === 'notifications' && (
                  <NotificationsScreen
                    notifications={notifications}
                    onMarkAllAsRead={() => {
                      setNotifications((prev) =>
                        prev.map((n) => ({ ...n, read: true }))
                      );
                      addToast(
                        profile.language === 'en'
                          ? 'Notifications Marked as Read'
                          : 'Notificações Marcadas como Lidas',
                        undefined,
                        'info'
                      );
                    }}
                    onNotificationAction={(notif) => {
                      if (notif.tripId) {
                        const match = trips.find((t) => t.id === notif.tripId);
                        if (match) {
                          setSelectedTrip(match);
                          setIsDetailOpen(true);
                        }
                      } else {
                        setCurrentTab('trips');
                      }
                    }}
                    language={profile.language}
                  />
                )}

                {currentTab === 'profile' && (
                  <ProfileSettingsScreen
                    profile={{ ...profile, theme: resolvedTheme }}
                    onUpdateProfile={(updated) => {
                      setProfile((prev) => ({ ...prev, ...updated }));
                      const targetUid = updated.uid || authUid;
                      if (targetUid && !updated.uid) {
                        updateUserProfileInFirestore(targetUid, updated).catch(console.error);
                      }
                      if (updated.uid) {
                        setAuthUid(updated.uid);
                      }
                    }}
                    onLogout={async () => {
                      clearGmailAccessToken();
                      setGmailConnectedEmail(null);
                      setGmailError(null);
                      await logoutFirebaseUser().catch(console.error);
                      setAuthUid(null);
                      setProfile(INITIAL_USER_PROFILE);
                      setTrips([]);
                      setAppStage('splash');
                    }}
                    timeOfDay={timeOfDay}
                    onChangeTimeOfDay={(tod) => setTimeOfDay(tod)}
                    onToggleDemoState={(st) => setDemoState(st)}
                    currentDemoState={demoState}
                    gmailConnectedEmail={gmailConnectedEmail}
                    onConnectGmail={handleConnectGmail}
                    onDisconnectGmail={handleDisconnectGmail}
                    gmailConnecting={gmailConnecting}
                    gmailError={gmailError}
                  />
                )}

                {currentTab === 'liveMap' && (
                  <LiveMapScreen
                    trips={trips}
                    profile={{ ...profile, theme: resolvedTheme }}
                    currentTime={currentTime}
                    onSelectTrip={(trip) => {
                      setSelectedTrip(trip);
                      setIsDetailOpen(true);
                    }}
                    onOpenVoiceHUD={(trip) => {
                      setVoiceHUDTargetTrip(trip || trips[0] || null);
                      setIsVoiceHUDOpen(true);
                    }}
                    onOpenNewTrip={() => setIsNewTripOpen(true)}
                    onMarkDeparted={handleMarkDeparted}
                    language={profile.language}
                  />
                )}
              </>
            )}
          </main>

          {/* OVERLAY: GMAIL AVISO IA LATE DISPATCH HUD */}
          {(() => {
            const resolvedHudTrip =
              (voiceHUDTargetTrip
                ? trips.find((tr) => tr.id === voiceHUDTargetTrip.id) || voiceHUDTargetTrip
                : null) ||
              trips[0] || {
                id: 'temp-trip',
                title: profile.language === 'en' ? 'Upcoming Meeting' : 'Próxima Reunião Comercial',
                clientName: profile.language === 'en' ? 'Client' : 'Cliente Convidado',
                attendees: [],
                originAddress: profile.language === 'en' ? 'Departure Location' : 'Local de Partida',
                destinationAddress: profile.language === 'en' ? 'Destination Address' : 'Local de Destino',
                scheduledTime: '15:00',
                durationMin: 60,
                travelTimeMin: 20,
                smartBufferMin: 12,
                departureTime: '14:28',
                trafficCondition: 'clear' as const,
                status: 'upcoming' as const,
                calendarSource: 'Google Calendar',
                calendarBlockInjected: true,
                transitMode: 'car' as const,
                distanceKm: 8.5,
              };

            return (
              <VoiceAIDispatchHUD
                isOpen={isVoiceHUDOpen}
                onClose={() => setIsVoiceHUDOpen(false)}
                targetTrip={resolvedHudTrip}
                currentTime={currentTime}
                senderName={profile.name}
                voiceTone={profile.voiceTone}
                language={profile.language}
                gmailConnectedEmail={gmailConnectedEmail}
                onConnectGmail={handleConnectGmail}
                onUpdateAttendees={handleUpdateAttendees}
                onToggleAutoAiWarning={handleToggleAutoAiWarning}
                onConfirmSendNow={executeTripLateWarning}
              />
            );
          })()}

          {/* OVERLAY: TRIP DETAIL MODAL WITH GOOGLE MAPS */}
          <TripDetailModal
            trip={
              selectedTrip
                ? trips.find((t) => t.id === selectedTrip.id) || selectedTrip
                : null
            }
            isOpen={isDetailOpen}
            onClose={() => {
              setIsDetailOpen(false);
              setSelectedTrip(null);
            }}
            onOpenVoiceHUD={(trip) => {
              setVoiceHUDTargetTrip(trip);
              setIsVoiceHUDOpen(true);
            }}
            onMarkDeparted={handleMarkDeparted}
            onUpdateBuffer={handleUpdateBuffer}
            onUpdateAttendees={handleUpdateAttendees}
            onToggleAutoAiWarning={handleToggleAutoAiWarning}
            onDeleteTrip={handleDeleteTrip}
            theme={resolvedTheme}
            language={profile.language}
          />

          {/* OVERLAY: TRIP CREATION MODAL WITH LIVE PREVIEW */}
          <TripCreationScreen
            isOpen={isNewTripOpen}
            onClose={() => setIsNewTripOpen(false)}
            onCreateTrip={handleCreateTrip}
            language={profile.language}
            currentTime={currentTime}
          />

          {/* SYSTEM TOAST NOTIFICATIONS */}
          <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        </div>
      </div>
    </APIProvider>
  );
}
