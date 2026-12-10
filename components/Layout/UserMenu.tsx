import React, { useState, useRef, useEffect, useContext } from 'react';
import { signOut } from 'next-auth/react';
import { clearDraftsBeforeSignOut } from '@/utils/app/composerDrafts';
import { IconLogout, IconCreditCard, IconRocket, IconShare, IconTools, IconUsers, IconShield, IconSun, IconMoon, IconX, IconCurrencyDollar, IconUser, IconSettings, IconHelp, IconLoader2, IconLayoutDashboard } from '@tabler/icons-react';
import { getUserMtdCosts } from '@/services/mtdCostService';
import { UserCostBreakdownModal } from './UserCostBreakdownModal';
import ColorPaletteSelector, { COLOR_PALETTES } from './ColorPaletteSelector';
import HomeContext from '@/components/Home/home.context';
import { AssistantAdminUI } from '../Admin/AssistantAdminUI';
import { AdminUI } from '../Admin/AdminUI';
import { UserCostsModal } from '../Admin/UserCostModal';
import { SettingDialog } from '../Settings/SettingDialog';
import { getSettings, saveSettings } from '@/utils/app/settings';
import { Settings } from '@/types/settings';
import { Modal } from '../ReusableComponents/Modal';
import { LayeredAssistantBuilder } from '../LayeredAssistants/LayeredAssistantBuilder';
import { saveUserSettings } from '@/services/settingsService';
import SharingDialog from '../Share/SharingDialog';
import { ThemeService } from '@/utils/whiteLabel/themeService';
import { Theme } from '@/types/settings';
import toast from 'react-hot-toast';
import { setUIPreference } from '@/components/NewUI/UIPreferenceBanner';
import { useUiSwitchPolicy } from '@/components/NewUI/shared/useUiSwitchPolicy';


interface UserMenuProps {
  email: string | null | undefined;
  name?: string | null;
  username?: string | null;
  cognitoDomain?: string;
  cognitoClientId?: string;
}

export const UserMenu: React.FC<UserMenuProps> = ({ 
  email, 
  name,
  username,
  cognitoDomain,
  cognitoClientId,
}) => {
  const { dispatch, state: { lightMode, showUserMenu, featureFlags, statsService, supportEmail, defaultAccount, adminRateLimits, groupRateLimits, honorPersonalRateLimit }, dispatch: homeDispatch } = useContext(HomeContext);
  const { canSwitchToNew } = useUiSwitchPolicy();
  const [mtdCost, setMtdCost] = useState<string>('0');
  const [mtdCostNumeric, setMtdCostNumeric] = useState<number>(0);
  const [showCostBreakdown, setShowCostBreakdown] = useState<boolean>(false);
  const [currentPalette, setCurrentPalette] = useState<string>('warm-browns');
  const [currentTone, setCurrentTone] = useState<'userPrimary' | 'userSecondary' | 'assistantPrimary' | 'assistantSecondary'>('userPrimary');
  const menuRef = useRef<HTMLDivElement>(null);
  const settingsActiveTab = useRef<string | undefined>(undefined);
  const pendingSettingsChanges = useRef<boolean>(false);

  const displayName = name || email?.split('@')[0] || 'User';

  const featureFlagsRef = useRef(featureFlags);

  useEffect(() => {
      featureFlagsRef.current = featureFlags;
      window.dispatchEvent(new Event('updateFeatureSettings'));
  }, [featureFlags]);

   const showMtdCost = featureFlags.mtdCost
   
   let settingRef = useRef<Settings | null>(null);
    // prevent recalling the getSettings function
    if (settingRef.current === null) settingRef.current = getSettings(featureFlags);


   const [showAssistantAdmin, setShowAssistantAdmin] = useState<boolean>(false);
   const [astGroupModalData, setAstGroupModalData] = useState<any>(undefined);
   const [showAdminInterface, setShowAdminInterface] = useState<boolean>(false);
   const [showUserCosts, setShowUserCosts] = useState<boolean>(false);
   const [showSettings, setShowSettings] = useState<boolean>(false);
   const [showSharingDialog, setShowSharingDialog] = useState<boolean>(false);
   const [showLayeredBuilder, setShowLayeredBuilder] = useState<boolean>(false);
   const [layeredBuilderData, setLayeredBuilderData] = useState<any>(null);
   const layeredBuilderSaveFnRef = useRef<(() => void) | null>(null);


    useEffect(() => {
        const handleAstAdminEvent = (event:any) => {
            if (!featureFlagsRef.current.assistantAdminInterface) return;
            const isAstAdminOpen = event.detail.isOpen;
            setAstGroupModalData({
                ...event.detail.data,
                tabToOpen: event.detail.data?.tabToOpen
            });
            setShowAssistantAdmin(isAstAdminOpen);
        };

        const handleLayeredBuilderEvent = (event: any) => {
            if (event.detail.isOpen) {
                setLayeredBuilderData(event.detail.data);
                setShowLayeredBuilder(true);
            } else {
                setShowLayeredBuilder(false);
                setLayeredBuilderData(null);
                layeredBuilderSaveFnRef.current = null;
            }
        };

        const handleOpenCostBreakdown = () => setShowCostBreakdown(true);

        window.addEventListener('openAstAdminInterfaceTrigger', handleAstAdminEvent);
        window.addEventListener('openLayeredBuilderTrigger', handleLayeredBuilderEvent);
        window.addEventListener('openCostBreakdown', handleOpenCostBreakdown);

        return () => {
            window.removeEventListener('openAstAdminInterfaceTrigger', handleAstAdminEvent);
            window.removeEventListener('openLayeredBuilderTrigger', handleLayeredBuilderEvent);
            window.removeEventListener('openCostBreakdown', handleOpenCostBreakdown);
        };
    }, []);


  // Initialize current palette and tone from localStorage
  useEffect(() => {
    const savedPalette = localStorage.getItem('chatColorPalette') || 'warm-browns';
    const savedTone = localStorage.getItem('avatarColorTone') || 'userPrimary';
    setCurrentPalette(savedPalette);
    setCurrentTone(savedTone as 'userPrimary' | 'userSecondary' | 'assistantPrimary' | 'assistantSecondary');
  }, []);

  const handleToggleMenu = () => {
    dispatch({ field: 'showUserMenu', value: !showUserMenu });
  };

  const handleClose = async () => {
    dispatch({ field: 'showUserMenu', value: false });
    // Save pending settings to backend before closing
    if (pendingSettingsChanges.current) {
      const currentSettings = getSettings(featureFlags);
      const result = await saveUserSettings(currentSettings);
      pendingSettingsChanges.current = false;
    }
    
  };

  const handleThemeToggle = () => {
    const newTheme: Theme = lightMode === 'dark' ? 'light' : 'dark';
    dispatch({ field: 'lightMode', value: newTheme });
    ThemeService.setTheme(newTheme); // Persist theme preference
    
    // Save to localStorage immediately, defer backend save until menu close
    const currentSettings = getSettings(featureFlags);
    const updatedSettings: Settings = {
      ...currentSettings,
      theme: newTheme
    };
    saveSettings(updatedSettings);
    pendingSettingsChanges.current = true;
  };

  // Handle palette change immediately
  const handlePaletteChange = (paletteId: string) => {
    setCurrentPalette(paletteId);
    
    // Save to localStorage immediately, defer backend save until menu close
    const currentSettings = getSettings(featureFlags);
    const updatedSettings: Settings = {
      ...currentSettings,
      chatColorPalette: paletteId
    };
    saveSettings(updatedSettings);
    pendingSettingsChanges.current = true;
  };

  // Handle tone cycling - this will be called from ColorPaletteSelector
  const handleToneCycle = (paletteId: string) => {
    if (paletteId === currentPalette) {
      // Cycle through tones for the same palette
      const tones: ('userPrimary' | 'userSecondary' | 'assistantPrimary' | 'assistantSecondary')[] = 
        ['userPrimary', 'userSecondary', 'assistantPrimary', 'assistantSecondary'];
      const currentIndex = tones.indexOf(currentTone);
      const nextIndex = (currentIndex + 1) % tones.length;
      const nextTone = tones[nextIndex];
      
      setCurrentTone(nextTone);
      
      // Save to localStorage immediately, defer backend save until menu close
      const currentSettings = getSettings(featureFlags);
      const updatedSettings: Settings = {
        ...currentSettings,
        avatarColorTone: nextTone
      };
      saveSettings(updatedSettings);
      pendingSettingsChanges.current = true;
    } else {
      // Different palette selected, reset to userPrimary
      setCurrentPalette(paletteId);
      setCurrentTone('userPrimary');
      
      // Save to localStorage immediately, defer backend save until menu close
      const currentSettings = getSettings(featureFlags);
      const updatedSettings: Settings = {
        ...currentSettings,
        chatColorPalette: paletteId,
        avatarColorTone: 'userPrimary'
      };
      saveSettings(updatedSettings);
      pendingSettingsChanges.current = true;
    }
  };

  const handleClickOutside = (event: MouseEvent) => {
    if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
      handleClose();
    }
  };

  useEffect(() => {
    const handleFeatureFlagsEvent = (event:any) => {
        settingRef.current = getSettings(featureFlags);
        // Update palette and tone state from fetched settings
        const settings = settingRef.current;
        if (settings.chatColorPalette) {
            setCurrentPalette(settings.chatColorPalette);
        }
        if (settings.avatarColorTone) {
            setCurrentTone(settings.avatarColorTone);
        }
    };
    const handleSettingsEvent = (event:any) => {
        settingsActiveTab.current = event.detail?.openToTab;
        setShowSettings(true);
    }
    window.addEventListener('updateFeatureSettings', handleFeatureFlagsEvent);
    window.addEventListener('openSettingsTrigger', handleSettingsEvent);
    return () => {
        window.removeEventListener('updateFeatureSettings', handleFeatureFlagsEvent)
        window.removeEventListener('openSettingsTrigger', handleSettingsEvent)
    }
  }, [featureFlags]);

  useEffect(() => {
    if (showUserMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
      };
    }
  }, [showUserMenu]);

  useEffect(() => {
    if (showMtdCost && email && showUserMenu) {
      let isFetching = false;

      const fetchMtdCost = async () => {
        if (isFetching) return;
        isFetching = true;
        try {
          const result = await getUserMtdCosts();
          if (result.success) {
            const numeric = result.data.totalCost;
            setMtdCostNumeric(numeric);
            setMtdCost(numeric > 0 && numeric < 0.01 ? '<$0.01' : `$${numeric.toFixed(2)}`);
          } else {
            setMtdCostNumeric(0);
            setMtdCost('$0.00');
          }
        } catch (error) {
          console.error("Error fetching MTD cost:", error);
          setMtdCostNumeric(0);
          setMtdCost('$0.00');
        } finally {
          isFetching = false;
        }
      };

      fetchMtdCost();

      return () => {
        isFetching = false;
      };
    }
  }, [email, showMtdCost, showUserMenu]);

  const federatedSignOut = async () => {
    // Unsent prompt text is private to this user: drop it before leaving.
    await clearDraftsBeforeSignOut(email);
    await signOut();
    // Handle Cognito logout if needed
    if (cognitoDomain && cognitoClientId) {
      const signoutRedirectUrl = `${window.location.protocol}//${window.location.hostname}${window.location.port ? `:${window.location.port}` : ''}`;
      window.location.replace(
        `${cognitoDomain}/logout?client_id=${cognitoClientId}&logout_uri=${encodeURIComponent(signoutRedirectUrl)}`
      );
    }
  };

  const handleSwitchToNewUI = async () => {
    // The visual gate is not the only gate: a stale menu must not switch either.
    if (!canSwitchToNew) return;
    statsService.trackEvent('UI Switch Clicked', { 'From': 'classic', 'To': 'new' });
    handleClose();
    // Show loading toast while switching
    const loadingToast = toast.loading('Switching to New UI...');

    try {
      // setUIPreference refuses the change when the rollout policy forbids it, and
      // reports whether the server accepted it (the server value wins on reload).
      const { applied, persisted } = await setUIPreference('new');
      if (!applied || !persisted) {
        toast.error('Failed to switch UI. Please try again.', { id: loadingToast });
        return;
      }

      toast.success('Switched to New UI!', { id: loadingToast });

      // Reload to apply changes
      setTimeout(() => {
        window.location.reload();
      }, 500);
    } catch (error) {
      console.error('Error switching to New UI:', error);
      toast.error('Failed to switch UI. Please try again.', { id: loadingToast });
    }
  };

  // Get user initials for avatar
  const getUserInitials = () => {
    if (name) {
      let processedName = name;
      // If name contains comma, flip the parts (Last, First -> First Last)
      if (name.includes(',')) {
        const parts = name.split(',').map(part => part.trim());
        if (parts.length === 2) {
          processedName = `${parts[1]} ${parts[0]}`;
        }
      }
      return processedName.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
    }
    return email?.charAt(0).toUpperCase() || 'U';
  };

  // Utilization helpers — same showPersonal rule as RateLimitUtilization
  const getEffectiveRateLimit = () => {
    const personal = defaultAccount?.rateLimit;
    const hasPersonal = !!(personal && personal.rate !== null && personal.period !== 'Unlimited');
    const hasAdminOrGroup = (adminRateLimits ?? []).some((l: any) => l.rate !== null && l.period !== 'Unlimited')
        || (groupRateLimits ?? []).some((g: any) => g.limits.some((l: any) => l.rate !== null && l.period !== 'Unlimited'));
    const honorScope = honorPersonalRateLimit?.scope ?? 'both';
    const honorApplies = !!(honorPersonalRateLimit?.enabled) && (honorScope === 'both' || honorScope === 'amplifyAccount');
    const showPersonal = hasPersonal && (!hasAdminOrGroup || honorApplies);
    return showPersonal ? personal : null;
  };

  const getUtilizationPercent = (): number | null => {
    const limit = getEffectiveRateLimit();
    if (!limit || !limit.rate || limit.rate === 0) return null;
    return Math.min((mtdCostNumeric / limit.rate) * 100, 100);
  };

  const getMtdColors = (pct: number | null) => {
    if (pct === null || pct < 50) return { text: 'text-blue-600 dark:text-blue-400', bar: 'bg-blue-500', ring: null, pulse: false };
    if (pct < 80) return { text: 'text-yellow-600 dark:text-yellow-400', bar: 'bg-yellow-400', ring: 'ring-yellow-400', pulse: false };
    return { text: 'text-red-600 dark:text-red-400', bar: 'bg-red-500', ring: 'ring-red-500', pulse: true };
  };

  // Get current color palette's userPrimary color
  const getAvatarBackgroundColor = () => {
    const palette = COLOR_PALETTES.find(p => p.id === currentPalette);
    return palette?.[currentTone] || '#B45309'; // fallback to warm-browns userPrimary
  };

  // Simple function to determine if text should be black or white based on background brightness
  const getContrastTextColor = (hexColor: string) => {
    // Remove the # if present
    const hex = hexColor.replace('#', '');
    
    // Convert to RGB
    const r = parseInt(hex.substr(0, 2), 16);
    const g = parseInt(hex.substr(2, 2), 16);
    const b = parseInt(hex.substr(4, 2), 16);
    
    // Calculate perceived luminance using weighted formula
    // Human eyes are more sensitive to green, less to blue
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b);
    
    // Return black text for bright backgrounds, white for dark
    return luminance > 140 ? '#000000' : '#FFFFFF';
  };

  // Get gradient background
  const getAvatarGradient = () => {
    const baseColor = getAvatarBackgroundColor();
    
    // Convert hex to RGB for gradient calculations
    const hex = baseColor.replace('#', '');
    const r = parseInt(hex.substr(0, 2), 16);
    const g = parseInt(hex.substr(2, 2), 16);
    const b = parseInt(hex.substr(4, 2), 16);
    
    // Create much more distinct diagonal gradient
    // Much lighter version (add 80 for strong brightness)
    const lightR = Math.min(255, r + 80);
    const lightG = Math.min(255, g + 80);
    const lightB = Math.min(255, b + 80);
    
    // Much darker version (subtract 60 for strong contrast)
    const darkR = Math.max(0, r - 60);
    const darkG = Math.max(0, g - 60);
    const darkB = Math.max(0, b - 60);
    
    const lightColor = `rgb(${lightR}, ${lightG}, ${lightB})`;
    const darkColor = `rgb(${darkR}, ${darkG}, ${darkB})`;
    
    return `linear-gradient(135deg, ${lightColor} 0%, ${baseColor} 50%, ${darkColor} 100%)`;
  };

  // Get hover gradient (even more dramatic)
  const getHoverGradient = () => {
    const baseColor = getAvatarBackgroundColor();
    
    // Convert hex to RGB
    const hex = baseColor.replace('#', '');
    const r = parseInt(hex.substr(0, 2), 16);
    const g = parseInt(hex.substr(2, 2), 16);
    const b = parseInt(hex.substr(4, 2), 16);
    
    // Create very dramatic variations for hover
    const brightR = Math.min(255, r + 100);
    const brightG = Math.min(255, g + 100);
    const brightB = Math.min(255, b + 100);
    
    const shadowR = Math.max(10, r - 80);
    const shadowG = Math.max(10, g - 80);
    const shadowB = Math.max(10, b - 80);
    
    const brightColor = `rgb(${brightR}, ${brightG}, ${brightB})`;
    const shadowColor = `rgb(${shadowR}, ${shadowG}, ${shadowB})`;
    
    return `radial-gradient(ellipse at top left, ${brightColor} 0%, ${baseColor} 40%, ${shadowColor} 100%)`;
  };

  const sendEventToHideItemsAroundCodeBase = (shouldHide: boolean) => {
    window.dispatchEvent(new CustomEvent('openFullScreenPanel', { detail: { isOpen: shouldHide }} ));
  }

  useEffect(() => {
    sendEventToHideItemsAroundCodeBase(showAssistantAdmin || showAdminInterface || showUserCosts || showLayeredBuilder);
  }, [showAssistantAdmin, showAdminInterface, showUserCosts, showLayeredBuilder]);


  return (
    <>
      {/* Cost Breakdown Modal */}
      {showCostBreakdown && email && (
        <UserCostBreakdownModal
          email={email}
          onClose={() => setShowCostBreakdown(false)}
        />
      )}

      {/* Persistent User Button - Always visible in top right */}
      <button
        onClick={handleToggleMenu}
        className={`fixed top-4 right-4 z-50 rounded-full ${
          (() => {
            const pct = getUtilizationPercent();
            const colors = getMtdColors(pct);
            if (!colors.ring) return '';
            return `ring-2 ring-offset-2 ${colors.ring}${colors.pulse ? ' animate-pulse' : ''}`;
          })()
        }`}
        title="User Menu"
        id="userMenu"
      >
        <div 
          className="cursor-pointer animate-pop"
          style={{
            background: getAvatarGradient(),
            borderRadius: '2rem',
            width: '45px',
            height: '45px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 4px 8px rgba(0, 0, 0, 0.3)',
            transition: 'all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
            animation: 'pop 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
            transformOrigin: 'center',
            padding: '2px'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.transform = 'scale(1.1)';
            e.currentTarget.style.background = getHoverGradient();
            e.currentTarget.style.boxShadow = '0 6px 12px rgba(0, 0, 0, 0.4)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.transform = 'scale(1.0)';
            e.currentTarget.style.background = getAvatarGradient();
            e.currentTarget.style.boxShadow = '0 4px 8px rgba(0, 0, 0, 0.3)';
          }}
        >
          {/* White ring */}
          <div
            style={{
              background: 'white',
              borderRadius: '50%',
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1px'
            }}
          >
            {/* Inner colored circle with initials */}
            <div
              style={{
                background: getAvatarGradient(),
                borderRadius: '50%',
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              {/* User Avatar with initials */}
              <div 
                className="font-semibold font-sans text-white" 
                style={{ color: getContrastTextColor(getAvatarBackgroundColor()) }}
              >
                {getUserInitials()}
              </div>
            </div>
          </div>
          <style jsx>{`
            @keyframes pop {
              0% {
                transform: scale(0.8);
                opacity: 0.8;
              }
              50% {
                transform: scale(1.05);
              }
              100% {
                transform: scale(1.0);
                opacity: 1;
              }
            }
            .animate-pop {
              animation: pop 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275);
            }
          `}</style>
        </div>
      </button>

      {/* Dropdown Menu - Only visible when showUserMenu is true */}
      {showUserMenu && (
        <div className="fixed inset-0 z-[9998] flex items-start justify-end p-4 mt-[-1px]">
          {/* Backdrop */}
          <div 
            className="absolute inset-0 bg-black bg-opacity-25"
            onClick={handleClose}
          />

          {/* Menu */}
          <div 
            ref={menuRef}
            className="relative mt-12 py-2 w-52 bg-white dark:bg-[#202123] rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-xl max-h-[calc(100vh-4rem)] overflow-y-auto"
            id="userScroll"
            style={{
              boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
            }}
          >
            {/* Close button */}
            <button
              onClick={handleClose}
              className="absolute top-3 right-3 p-1 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors"
              title="Close menu"
            >
              <IconX size={16} className="text-neutral-500 dark:text-neutral-400" />
            </button>

            <div className="px-4 py-3 border-b border-neutral-200 dark:border-neutral-600/50 pr-10">
              <div className="sidebar-title truncate text-neutral-800 dark:text-neutral-100 mb-0.5">{displayName}</div>
              {/* {username && (
                <div className="flex items-center gap-1 truncate text-neutral-600 dark:text-neutral-300 text-xs font-medium mb-0.5">
                  <IconUser size={12} className="text-neutral-500 dark:text-neutral-400" />
                  <span className="truncate">{username}</span>
                </div>
              )} */}
              <div className="truncate text-neutral-500 dark:text-neutral-400 text-xs font-medium">{email}</div>
            </div>

            {showMtdCost && (
              <div
                className="px-4 py-3 border-b border-neutral-200 dark:border-neutral-600/50 cursor-pointer hover:bg-neutral-50 dark:hover:bg-neutral-700/40 transition-colors"
                onClick={() => setShowCostBreakdown(true)}
                title="Click for cost breakdown"
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <IconCreditCard size={16} className={`enhanced-icon ${
                    (() => { const pct = getUtilizationPercent(); return pct !== null && pct >= 80 ? 'text-red-500' : pct !== null && pct >= 50 ? 'text-yellow-500' : 'text-blue-500'; })()
                  }`} />
                  <div className="sidebar-text font-medium text-neutral-700 dark:text-neutral-300">Month-To-Date Cost</div>
                </div>
                {mtdCost === '0' ? (
                  <div className="flex justify-center"><IconLoader2 size={24} className="animate-spin" /></div>
                ) : (
                  <>
                    <div className={`text-lg font-bold text-center transition-all duration-300 hover:scale-105 ${
                      getMtdColors(getUtilizationPercent()).text
                    }`} style={{ textShadow: '0 1px 2px rgba(0,0,0,0.1)' }}>
                      {mtdCost}
                    </div>
                    <div className="text-center">
                      <span
                        className="text-[11px] text-neutral-400 dark:text-neutral-500 hover:text-blue-500 dark:hover:text-blue-400 cursor-pointer transition-colors underline underline-offset-2"
                        onClick={(e) => { e.stopPropagation(); setShowCostBreakdown(true); }}
                      >
                        View breakdown
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="px-4 py-3 border-b border-neutral-200 dark:border-neutral-600/50">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-300">
                    Theme
                  </span>
                </div>
                <div className="relative">
                  <button
                    onClick={handleThemeToggle}
                    className="relative flex items-center w-16 h-8 bg-neutral-200 dark:bg-neutral-600 rounded-full transition-colors duration-300 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-1"
                    id={`switchTo${lightMode === 'dark' ? 'light' : 'dark'}Mode`}
                    title={`Switch to ${lightMode === 'dark' ? 'light' : 'dark'} mode`}
                  >
                    {/* Toggle slider */}
                    <div
                      className={`absolute w-7 h-7 bg-white dark:bg-neutral-300 rounded-full shadow-md transform transition-transform duration-300 flex items-center justify-center ${
                        lightMode === 'dark' ? 'translate-x-8' : 'translate-x-0.5'
                      }`}
                    >
                      {lightMode === 'dark' ? (
                        <IconMoon size={14} className="text-blue-600" />
                      ) : (
                        <IconSun size={14} className="text-amber-600" />
                      )}
                    </div>

                    {/* Background icons */}
                    <div className="absolute inset-0 flex items-center justify-between px-1.5 pointer-events-none">
                      <IconSun size={12} className={`transition-opacity duration-300 ${lightMode === 'light' ? 'opacity-0' : 'opacity-40 text-amber-300'}`} />
                      <IconMoon size={12} className={`transition-opacity duration-300 ${lightMode === 'dark' ? 'opacity-0' : 'opacity-40 text-blue-300'}`} />
                    </div>
                  </button>
                </div>
              </div>
            </div>

            <ColorPaletteSelector onPaletteChange={handlePaletteChange} onToneCycle={handleToneCycle} currentPalette={currentPalette} />

            <div className="py-1">
              { (
                <button
                  onClick={() => {
                    setShowSharingDialog(true);
                    handleClose();
                  }}
                  id="sharingCenter"
                  className={commonClassname}
                >
                  <IconShare size={16} className="icon-pop-group enhanced-icon text-green-500" />
                  <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">Sharing</span>
                </button>
              )}
              { (
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    homeDispatch({field: 'page', value: 'home'});
                    handleClose();
                  }}
                  id="myDataFiles"
                  className={commonClassname}
                >
                  <IconRocket size={16} className="icon-pop-group enhanced-icon text-blue-500" />
                  <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">My Data</span>
                </button>

                
              )}
              { featureFlagsRef.current.adminInterface && <>
                <button
                  onClick={() => {
                    setShowAdminInterface(true);
                    handleClose();
                  }}
                  id="adminInterface"
                  className={commonClassname}
                >
                  <IconShield size={16} className="icon-pop-group enhanced-icon text-red-500" />
                  <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">Admin</span>
                </button>
              
                <button
                  onClick={() => {
                    setShowUserCosts(true);
                    handleClose();
                  }}
                  id="userCostInterface"
                  className={commonClassname}
                >
                  <IconCurrencyDollar size={16} className="icon-pop-group enhanced-icon text-green-500" />
                  <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">User Costs</span>
                </button>
              </>
              }
              <button
                onClick={() => {
                  setShowSettings(true);
                  handleClose();
                }}
                id="settingsInterface"
                className={commonClassname}
              >
         <IconSettings size={16} className="icon-pop-group enhanced-icon text-purple-500" />
                <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">Settings</span>
              </button>

              {canSwitchToNew && (
              <button
                onClick={handleSwitchToNewUI}
                className={commonClassname}
                id="switchToNewUI"
                title="Switch to the new UI experience"
              >
                <IconLayoutDashboard size={16} className="icon-pop-group enhanced-icon text-blue-500" />
                <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">Switch to New UI</span>
              </button>
              )}

              <button
                onClick={() => { window.location.href = `mailto:${supportEmail}`}}
                className={commonClassname}
                id="sendFeedbackInterface"
              >
                <IconHelp size={16} className="icon-pop-group enhanced-icon text-red-500" />
                <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">Send Feedback</span>
              </button>

              <button
                onClick={federatedSignOut}
                className={commonClassname}
                id="logout"
              >  
                <IconLogout size={16} className="icon-pop-group enhanced-icon text-neutral-700 dark:text-neutral-200" />
                <span className="sidebar-text font-medium text-neutral-700 dark:text-neutral-200">Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="text-black dark:text-white">
        {showSettings && <SettingDialog open={showSettings} onClose={() => { settingsActiveTab.current = undefined; setShowSettings(false); }} openToTab={settingsActiveTab.current} />}
        {/* Allow this to render upon every open  */}
        {showAssistantAdmin && featureFlagsRef.current.assistantAdminInterface &&
         <AssistantAdminUI
            open={showAssistantAdmin}
            openToGroup={astGroupModalData?.group}
            openToAssistant={astGroupModalData?.assistant}
            openToLayeredAssistant={astGroupModalData?.layeredAssistant}
            tabToOpen={astGroupModalData?.tabToOpen}
        /> }

        { featureFlagsRef.current.adminInterface && 
        <>
        {showAdminInterface && 
        <AdminUI
            open={showAdminInterface}
            onClose={() => setShowAdminInterface(false) }
        />}
        <UserCostsModal
            open={showUserCosts}
            onClose={() => setShowUserCosts(false) }
        />
        </>}

        <SharingDialog
            open={showSharingDialog}
            onClose={() => setShowSharingDialog(false)}
        />

        {showLayeredBuilder && layeredBuilderData && (
            <Modal
                title={layeredBuilderData.title || 'Layered Assistant Builder'}
                content={
                    <LayeredAssistantBuilder
                        onClose={() => {
                            setShowLayeredBuilder(false);
                            setLayeredBuilderData(null);
                            layeredBuilderSaveFnRef.current = null;
                        }}
                        onSave={layeredBuilderData.onSave}
                        initialData={layeredBuilderData.initialData}
                        onRegisterSave={(fn: any) => { layeredBuilderSaveFnRef.current = fn; }}
                        assistants={layeredBuilderData.assistants}
                    />
                }
                fullScreen={true}
                onCancel={() => {
                    setShowLayeredBuilder(false);
                    setLayeredBuilderData(null);
                    layeredBuilderSaveFnRef.current = null;
                }}
                onSubmit={() => { layeredBuilderSaveFnRef.current?.(); }}
                showSubmit={true}
                submitLabel="Save"
                showCancel={true}
                cancelLabel="Cancel"
                showClose={true}
                disableContentAnimation={true}
            />
        )}

      </div>
    </>
  );
};

const commonClassname = "group flex w-full items-center gap-3 px-4 py-2 cursor-pointer hover:bg-neutral-100 dark:hover:bg-[#343541]/90 transition-all duration-200";


export default UserMenu;