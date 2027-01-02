import { useState, useEffect } from 'react';
import { supabase } from './supabaseClient';
import { Spinner, EyeIcon, EyeSlashIcon } from './SharedUI';
import { ArrowLeft } from 'lucide-react';
import { getWorkerEmail, getLegacyWorkerEmail } from './constants';
import { buttonClass, CloseButton, Select } from './components/ui';
import { generateId, escapeIlike } from './utils';
import { readLoginNotice, clearLoginNotice } from './services/loginNotice';
import { setAuthPersistence } from './services/authSession';

const ALREADY_HAS_SHOP = 'This system already has a shop. Log in with the owner email instead.';
const CONFIRM_EMAIL = 'The shop is not registered yet. If your shop is already set up, tap "Log in here" below and use the owner email. If this is a new shop, open the link sent to this email, then press Register again.';
const NOT_ALLOWED = 'A new shop cannot be registered here. If your shop is already set up, tap "Log in here" below and use the owner email.';

export default function EntryFlow({ onLoginSuccess, isSetupNeeded, onSetupComplete, shopSettings }) {
  const [step, setStep] = useState(1);
  const [role, setRole] = useState(null);
  const [operatorId, setOperatorId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // Why the user was signed out (shown above the login, cleared once they sign in)
  const [notice, setNotice] = useState(readLoginNotice);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [workersList, setWorkersList] = useState([]);
  const [, setLoadingWorkers] = useState(false);

  const [shopName, setShopName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSettingUp, setIsSettingUp] = useState(false);
  const [isExistingLogin, setIsExistingLogin] = useState(true); // a new device almost always belongs to a shop that exists
  const [shopAddress, setShopAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [upiId, setUpiId] = useState('');
  const [logoFile, setLogoFile] = useState(null);
  const [logoPreview, setLogoPreview] = useState(null);

  const [showSetupPassword, setShowSetupPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [ownerEmail, setOwnerEmail] = useState(localStorage.getItem('owner_email') || '');

  useEffect(() => {
    if (step === 2 && role === 'worker' && shopSettings?.id) {
      const fetchWorkers = async () => {
        setLoadingWorkers(true);
        try {
          let { data, error: namesError } = await supabase.rpc('pos_staff_login_names', { p_shop_id: shopSettings.id });
          if (namesError) {
            // Before the database script is run the names are read from the staff list
            ({ data } = await supabase
              .from('workers')
              .select('name')
              .eq('shop_id', shopSettings.id)
              .order('name'));
          }
          if (data && data.length > 0) {
            setWorkersList(data);
            setOperatorId(prev => prev || data[0].name);
          }
        } catch (e) {
          console.error(e);
        } finally {
          setLoadingWorkers(false);
        }
      };
      fetchWorkers();
    }
  }, [step, role, shopSettings]);

  // Once there is a shop, the database refuses new ones: offer only the login
  const [registrationClosed, setRegistrationClosed] = useState(false);
  useEffect(() => {
    if (!isSetupNeeded) return undefined;
    let alive = true;
    (async () => {
      try {
        const { data } = await supabase.rpc('pos_registration_open');
        if (alive && data === false) {
          setRegistrationClosed(true);
          setIsExistingLogin(true);
        }
      } catch { /* offline, or the database script has not been run: both stay available */ }
    })();
    return () => { alive = false; };
  }, [isSetupNeeded]);

  const [isSendingReset, setIsSendingReset] = useState(false);
  const [resetSent, setResetSent] = useState('');
  const handleForgotPassword = async () => {
    const email = String(shopSettings?.admin_email || ownerEmail || '').trim();
    setResetSent('');
    if (!email.includes('@')) return setError('Type the owner email first, then press "Forgot password?".');
    setError('');
    setIsSendingReset(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/` });
      if (resetError) throw resetError;
      setResetSent('If this is the owner email, a link to set a new password is on its way. Check the inbox and the spam folder.');
    } catch (err) {
      setError(`The email could not be sent: ${err.message}`);
    } finally {
      setIsSendingReset(false);
    }
  };
  const forgotPassword = (
    <div className="text-center">
      {resetSent && <p role="status" className="text-sm mb-2 text-[var(--color-success)]">{resetSent}</p>}
      <button type="button" onClick={handleForgotPassword} disabled={isSendingReset} className="tap-area relative text-sm font-semibold hover:underline focus:outline-none text-[var(--color-accent)]">
        {isSendingReset ? 'Sending…' : 'Forgot password?'}
      </button>
    </div>
  );

  const handleLogoSelect = (e) => {
    const file = e.target.files[0];
    if (file) {
      if (file.size > 2 * 1024 * 1024) {
        setError('Logo must be under 2MB.');
        return;
      }
      setLogoFile(file);
      setLogoPreview(URL.createObjectURL(file));
    }
  };

  const handleOwnerLogin = async (e) => {
    e.preventDefault();
    const cleanEmail = ownerEmail.trim();
    const cleanPass = setupPassword.trim();
    if (!cleanEmail || !cleanPass) return setError('Email and password are required.');

    setIsSettingUp(true);
    setError('');

    try {
      setAuthPersistence(true); // this device is being set up for the shop: stay signed in
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password: cleanPass
      });
      if (signInError) throw signInError;

      const { data: shopData, error: dbError } = await supabase
        .from('shop_settings')
        .select('*')
        .ilike('admin_email', cleanEmail)
        .single();

      if (dbError?.code === 'PGRST116') throw new Error('No shop uses this email. Log in with the email the shop was registered with.');
      if (dbError) throw new Error('Could not load your shop details. Check the internet and try again.');
      
      localStorage.setItem('owner_email', cleanEmail);
      localStorage.setItem('shop_id', shopData.id);
      try {
        localStorage.setItem('cached_shop_settings', JSON.stringify(shopData));
      } catch (e) {}
      onSetupComplete(shopData);
      if (onLoginSuccess) {
        onLoginSuccess('owner', true);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSettingUp(false);
    }
  };

  const handleSetup = async (e) => {
    e.preventDefault();
    const cleanShop = shopName.trim();
    const cleanOwner = ownerName.trim();
    const cleanEmail = ownerEmail.trim();
    const cleanPass = setupPassword.trim();

    if (!cleanShop || !cleanOwner || !cleanEmail || !cleanPass) return setError('Shop Name, Owner Name, Email, and Password are required.');
    if (!cleanEmail.includes('@')) return setError('Please enter a valid email address.');
    if (cleanPass.length < 6) return setError('Password must be at least 6 characters long.');
    if (cleanPass !== confirmPassword.trim()) return setError('Passwords do not match.');

    setIsSettingUp(true);
    setError('');

    try {
      setAuthPersistence(true); // first-time shop setup: stay signed in on this device
      // Ask first: a refused registration must not leave a login without a shop behind
      const { data: open } = await supabase.rpc('pos_registration_open');
      if (open === false) {
        setRegistrationClosed(true);
        setIsExistingLogin(true);
        throw new Error(ALREADY_HAS_SHOP);
      }

      const { data: signUpData, error: authError } = await supabase.auth.signUp({ email: cleanEmail, password: cleanPass });

      if (authError) {
        if (authError.message.toLowerCase().includes('already registered')) {
          const { error: signInError } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password: cleanPass
          });
          
          if (signInError) {
            throw new Error('This email is already registered. Please use your existing password, or contact support.');
          }
        } else {
          throw new Error(authError.message);
        }
      } else if (!signUpData?.session) {
        // Supabase waits for the email to be confirmed. Without a login the shop cannot be saved.
        const { error: signInError } = await supabase.auth.signInWithPassword({ email: cleanEmail, password: cleanPass });
        if (signInError) throw new Error(CONFIRM_EMAIL);
      }

      // Upload logo if provided
      let logoUrl = null;
      if (logoFile) {
        const fileExt = logoFile.name.split('.').pop();
        // A random name: logo links are public, so the owner's email must not be in it
        const fileName = `logo_${generateId().replace(/[^a-z0-9]/gi, '')}.${fileExt}`;
        const { error: uploadError } = await supabase.storage
          .from('shop-logos')
          .upload(fileName, logoFile, { cacheControl: '3600', upsert: true });
        
        if (!uploadError) {
          const { data: urlData } = supabase.storage.from('shop-logos').getPublicUrl(fileName);
          logoUrl = urlData.publicUrl;
        } else {
          console.error("Logo upload failed:", uploadError);
        }
      }

      const shopRecord = {
        shop_name: cleanShop,
        owner_name: cleanOwner,
        admin_email: cleanEmail,
        shop_address: shopAddress.trim() || null,
        phone: phone.trim() || null,
        upi_id: upiId.trim() || null,
        logo_url: logoUrl,
      };

      const { data, error: dbError } = await supabase
        .from('shop_settings')
        .insert([shopRecord])
        .select();

      if (dbError) {
        if (dbError.message?.includes('shop_settings_admin_email_key') || dbError.code === '23505') {
          throw new Error('This email is already registered. Please log in instead.');
        }
        throw dbError;
      }
      
      if (data && data.length > 0) {
        localStorage.setItem('owner_email', cleanEmail);
        localStorage.setItem('shop_id', data[0].id);
        try {
          localStorage.setItem('cached_shop_settings', JSON.stringify(data[0]));
        } catch (e) {}
        onSetupComplete(data[0]);
        if (onLoginSuccess) {
          onLoginSuccess('owner', true);
        }
      }
    } catch (err) {
      // Sometimes Postgres errors come as objects with a message or details property
      const msg = err.details || err.message || JSON.stringify(err);
      if (msg.includes('shop_settings_admin_email_key')) {
        setError('This email is already registered. Please log in instead.');
      } else if (err.code === '42501' || /permission denied|row-level security/i.test(msg)) {
        setError(NOT_ALLOWED);
      } else {
        setError(msg);
      }
    } finally {
      setIsSettingUp(false);
    }
  };

  const handleRoleSelect = (selectedRole) => {
    setRole(selectedRole);
    setStep(2);
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');
    setIsAuthenticating(true);

    const targetId = role === 'owner' ? 'owner' : operatorId.trim();

    if (role === 'worker' && !targetId) {
      setError('Please select or enter your Staff Username.');
      setIsAuthenticating(false);
      return;
    }

    try {
      const targetEmail = role === 'owner' 
        ? (shopSettings?.admin_email || ownerEmail.trim()) 
        : getWorkerEmail(targetId, shopSettings?.id);

      setAuthPersistence(rememberMe);
      let { error: authError } = await supabase.auth.signInWithPassword({
        email: targetEmail,
        password,
      });

      // Backward compatibility: If scoped login failed, try legacy un-scoped email format
      if (authError && role === 'worker') {
        const legacyEmail = getLegacyWorkerEmail(targetId);
        if (legacyEmail !== targetEmail) {
          const legacyAttempt = await supabase.auth.signInWithPassword({
            email: legacyEmail,
            password,
          });
          if (!legacyAttempt.error) {
            authError = null;
          }
        }
      }

      if (authError) {
        setError(/not confirmed/i.test(String(authError.message || ''))
          ? (role === 'owner'
            ? 'This email is not confirmed yet. Open the confirmation email from Supabase, then log in.'
            : 'This staff login was never activated. Ask the owner to add this staff member again (same name and password) from the Staff page.')
          : 'Incorrect Password or Username. Access denied.');
        setIsAuthenticating(false);
        return;
      }

      // Server-side check: ensure the owner hasn't removed this staff member
      if (role === 'worker') {
        let workerQuery = supabase
          .from('workers')
          .select('name')
          .ilike('name', escapeIlike(targetId));
        if (shopSettings?.id) {
          workerQuery = workerQuery.eq('shop_id', shopSettings.id);
        }
        const { data: activeWorker, error: dbError } = await workerQuery.maybeSingle();

        if (!activeWorker || dbError) {
          await supabase.auth.signOut({ scope: 'local' });
          setError('This account was removed by the shop owner.');
          setIsAuthenticating(false);
          return;
        }
      }

      // Pass only the role — supabase-js manages the session token internally
      if (role === 'owner') {
        localStorage.setItem('owner_email', targetEmail);
      }
      onLoginSuccess(role === 'owner' ? 'owner' : targetId, rememberMe);
    } catch (_err) {
      setError('A system error occurred. Please try again.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  if (isSetupNeeded) {
    const inputClass = "w-full h-11 px-3 rounded-lg focus:outline-none text-sm";
    const inputStyle = { border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' };
    const labelClass = "block text-xs font-bold uppercase tracking-wider mb-1";
    const labelStyle = { color: 'var(--text-secondary)' };

    if (isExistingLogin) {
      return (
        <div className="min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex flex-col items-center justify-center p-4 bg-[var(--bg-primary)]">
          <div className="w-full max-w-sm p-6 md:p-8 rounded-lg border border-[var(--border-light)] shadow-2xl bg-[var(--bg-secondary)]">
            <h2 className="text-2xl font-semibold mb-1 text-[var(--text-primary)]">Owner Login</h2>
            <p className="mb-5 text-sm text-[var(--text-secondary)]">Log in to access your registered shop.</p>
            {notice && <p role="status" className="mb-4 rounded-md px-3 py-2.5 text-sm bg-[var(--color-warning-bg)] text-[var(--text-primary)]">{notice}</p>}
            <form onSubmit={handleOwnerLogin} className="space-y-4">
              <div>
                <label className={labelClass} style={labelStyle}>Email</label>
                <input type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} placeholder="you@example.com" className={inputClass} style={inputStyle} />
              </div>
              <div>
                <label className={labelClass} style={labelStyle}>Password</label>
                <div className="relative">
                  <input type={showSetupPassword ? 'text' : 'password'} value={setupPassword} onChange={(e) => setSetupPassword(e.target.value)} placeholder="Password" className={`${inputClass} pr-10`} style={inputStyle} />
                  <button type="button" onClick={() => setShowSetupPassword(!showSetupPassword)} aria-label={showSetupPassword ? 'Hide password' : 'Show password'} className="tap-area absolute inset-y-0 right-0 pr-3 flex items-center focus:outline-none text-[var(--text-tertiary)]" tabIndex="-1">
                    {showSetupPassword ? <EyeSlashIcon /> : <EyeIcon />}
                  </button>
                </div>
              </div>
              {error && <p className="text-sm font-semibold text-[var(--color-error)]">{error}</p>}
              <button type="submit" disabled={isSettingUp} className={buttonClass({ variant: 'primary', size: 'lg', className: 'w-full' })}>
                {isSettingUp ? <Spinner className="w-5 h-5 text-white" /> : 'Log In'}
              </button>
              {forgotPassword}
              {!registrationClosed && (
              <div className="text-center pt-2">
                <button type="button" onClick={() => { setIsExistingLogin(false); setError(''); }} className="text-sm font-semibold hover:underline focus:outline-none text-[var(--color-accent)]">
                  Don't have a shop? Register instead
                </button>
              </div>
              )}
            </form>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex flex-col items-center justify-center p-4 bg-[var(--bg-primary)]">
        <div className="w-full max-w-lg p-6 md:p-8 rounded-lg border border-[var(--border-light)] shadow-2xl max-h-[90vh] supports-[height:100dvh]:max-h-[90dvh] overflow-y-auto bg-[var(--bg-secondary)]">
          <h2 className="text-2xl font-semibold mb-1 text-[var(--text-primary)]">Register Your Shop</h2>
          <p className="mb-5 text-sm text-[var(--text-secondary)]">Set up your POS system in minutes.</p>
          <form onSubmit={handleSetup} className="space-y-4">
            
            {/* Logo Upload */}
            <div className="flex items-center gap-4">
              <label htmlFor="logo-upload" className="cursor-pointer flex-shrink-0">
                <div className="w-20 h-20 rounded-full border-2 border-dashed flex items-center justify-center overflow-hidden border-[var(--border-medium)] bg-[var(--bg-tertiary)]">
                  {logoPreview ? (
                    <img src={logoPreview} alt="Logo" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-3xl text-[var(--text-tertiary)]">+</span>
                  )}
                </div>
                <input id="logo-upload" type="file" accept="image/*" onChange={handleLogoSelect} className="hidden" />
              </label>
              <div>
                <p className="text-sm font-medium text-[var(--text-primary)]">Shop Logo</p>
                <p className="text-xs text-[var(--text-tertiary)]">Click to upload (Max 2MB)</p>
              </div>
            </div>

            {/* Required Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass} style={labelStyle}>Shop Name *</label>
                <input type="text" value={shopName} onChange={(e) => setShopName(e.target.value)} placeholder="Metro Hardware" className={inputClass} style={inputStyle} />
              </div>
              <div>
                <label className={labelClass} style={labelStyle}>Owner Name *</label>
                <input type="text" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} placeholder="Your Name" className={inputClass} style={inputStyle} />
              </div>
            </div>

            <div>
              <label className={labelClass} style={labelStyle}>Email *</label>
              <input type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} placeholder="you@example.com" className={inputClass} style={inputStyle} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass} style={labelStyle}>Password *</label>
                <div className="relative">
                  <input type={showSetupPassword ? 'text' : 'password'} value={setupPassword} onChange={(e) => setSetupPassword(e.target.value)} placeholder="Min 6 chars" className={`${inputClass} pr-10`} style={inputStyle} />
                  <button type="button" onClick={() => setShowSetupPassword(!showSetupPassword)} aria-label={showSetupPassword ? 'Hide password' : 'Show password'} className="tap-area absolute inset-y-0 right-0 pr-3 flex items-center focus:outline-none text-[var(--text-tertiary)]" tabIndex="-1">
                    {showSetupPassword ? <EyeSlashIcon /> : <EyeIcon />}
                  </button>
                </div>
              </div>
              <div>
                <label className={labelClass} style={labelStyle}>Confirm Password *</label>
                <div className="relative">
                  <input type={showConfirmPassword ? 'text' : 'password'} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Re-enter" className={`${inputClass} pr-10`} style={inputStyle} />
                  <button type="button" onClick={() => setShowConfirmPassword(!showConfirmPassword)} aria-label={showConfirmPassword ? 'Hide password' : 'Show password'} className="tap-area absolute inset-y-0 right-0 pr-3 flex items-center focus:outline-none text-[var(--text-tertiary)]" tabIndex="-1">
                    {showConfirmPassword ? <EyeSlashIcon /> : <EyeIcon />}
                  </button>
                </div>
              </div>
            </div>

            {/* Divider */}
            <div className="pt-2 pb-1">
              <p className="text-xs font-semibold  text-[var(--text-tertiary)]">— Bill & Contact Details (Optional) —</p>
            </div>

            <div>
              <label className={labelClass} style={labelStyle}>Shop Address</label>
              <textarea value={shopAddress} onChange={(e) => setShopAddress(e.target.value)} placeholder="Full address (printed on bills)" rows="2" className="w-full px-3 py-2 rounded-lg focus:outline-none text-sm resize-none" style={inputStyle} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelClass} style={labelStyle}>Phone Number</label>
                <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" className={inputClass} style={inputStyle} />
              </div>
              <div>
                <label className={labelClass} style={labelStyle}>UPI ID</label>
                <input type="text" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="shop@upi" className={inputClass} style={inputStyle} />
              </div>
            </div>

            {error && <p className="text-sm font-semibold text-[var(--color-error)]">{error}</p>}
            <button
              type="submit"
              disabled={isSettingUp}
              className={buttonClass({ variant: 'primary', size: 'lg', className: 'w-full' })}
            >
              {isSettingUp ? <Spinner className="w-5 h-5 text-white" /> : 'Register My Shop'}
            </button>
            <div className="text-center pt-2">
              <button type="button" onClick={() => { setIsExistingLogin(true); setError(''); }} className="tap-area relative text-sm font-semibold hover:underline focus:outline-none text-[var(--color-accent)]">
                Already registered? Log in here
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex flex-col items-center justify-center p-4 bg-[var(--bg-primary)]">
      <div className="w-full max-w-md p-8 short:p-4 md:p-10 rounded-lg overflow-hidden border border-[var(--border-light)] shadow-2xl bg-[var(--bg-secondary)]">
        <div className="text-center mb-8 pb-4 short:mb-3 short:pb-3 border-b border-b-[var(--border-medium)]">
          {shopSettings?.logo_url ? (
            <img
              src={shopSettings.logo_url}
              alt={shopSettings.shop_name || "Shop Logo"}
              className="mx-auto mb-4 short:hidden object-cover h-24 w-24 rounded-full border border-[var(--border-light)] shadow-sm"
            />
          ) : (
            <div
              className="mx-auto mb-4 short:hidden! flex items-center justify-center h-24 w-24 rounded-full border border-[var(--border-light)] shadow-sm font-bold text-3xl uppercase tracking-wider bg-[var(--bg-tertiary)] text-[var(--color-accent)]"
            >
              {(shopSettings?.shop_name || 'H').trim().charAt(0).toUpperCase()}
            </div>
          )}
          <h1 className="text-2xl font-semibold leading-snug w-[85%] max-w-[320px] mx-auto text-[var(--text-primary)]">
            {shopSettings?.shop_name}
          </h1>
          <p className="text-xs mt-2 text-[var(--text-tertiary)]">Who is using this device?</p>
        </div>

        {notice && (
          <div role="status" className="mb-5 -mt-3 flex items-start justify-between gap-3 rounded-md px-3 py-2.5 text-sm" style={{ backgroundColor: 'var(--color-warning-bg, var(--bg-tertiary))', border: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
            <span>{notice}</span>
            <CloseButton size="sm" label="Dismiss" onClick={() => { clearLoginNotice(); setNotice(''); }} />
          </div>
        )}

        {step === 1 && (
          <div className="mb-2 min-h-[150px] short:min-h-0 flex flex-col justify-center">
            <div className="space-y-3">
              <button
                onClick={() => handleRoleSelect('worker')}
                className={buttonClass({ variant: 'secondary', size: 'lg', className: 'w-full' })}
              >
                Staff Login
              </button>
              <button
                onClick={() => handleRoleSelect('owner')}
                className={buttonClass({ variant: 'primary', size: 'lg', className: 'w-full' })}
              >
                Owner Login
              </button>
            </div>
            
            <button
              onClick={() => {
                localStorage.removeItem('shop_id');
                localStorage.removeItem('cached_shop_settings');
                window.location.reload();
              }}
              className="mt-3 short:mt-1 min-h-11 text-xs text-center mx-auto hover:underline opacity-70 transition-opacity hover:opacity-100 w-full text-[var(--text-secondary)]"
            >
              Not your shop? Change it
            </button>
          </div>
        )}

        {step === 2 && (
          <div>
            <button
              onClick={() => { setStep(1); setError(''); setResetSent(''); setPassword(''); setOperatorId(''); }}
              className={buttonClass({ variant: 'ghost', size: 'sm', className: '-ml-3 mb-4' })}
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              Back
            </button>
            <h2 className="text-2xl font-semibold mb-2 text-[var(--text-primary)]">Welcome Back</h2>
            <p className="mb-6 text-sm text-[var(--text-secondary)]">
              {role === 'owner' ? 'Enter Owner Password' : 'Choose your name and enter your password'}
            </p>
            <form onSubmit={handleLogin} className="space-y-4">
              {role === 'worker' ? (
                workersList.length > 0 ? (
                  <div className="relative">
                    <Select
                      aria-label="Your name"
                      value={operatorId}
                      onChange={(e) => setOperatorId(e.target.value)}
                      className="w-full h-12 px-3 focus:outline-none text-lg cursor-pointer"
                      style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
                      autoFocus
                    >
                      {workersList.map((w, idx) => (
                        <option key={idx} value={w.name}>{w.name}</option>
                      ))}
                    </Select>
                  </div>
                ) : (
                  <input
                    type="text"
                    value={operatorId}
                    onChange={(e) => setOperatorId(e.target.value)}
                    placeholder="Staff Name"
                    autoCapitalize="words"
                    autoCorrect="off"
                    spellCheck={false}
                    className="w-full h-12 px-3 focus:outline-none text-lg"
                    style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
                    autoFocus
                  />
                )
              ) : null}
              <div className="relative">
                <input
                  type={showLoginPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="current-password"
                  placeholder={role === 'owner' ? 'Owner Password' : 'Login Password'}
                  className="w-full h-12 px-3 pr-10 focus:outline-none text-lg"
                  style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword(!showLoginPassword)}
                  aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                  className="tap-area absolute inset-y-0 right-0 pr-3 flex items-center focus:outline-none text-[var(--text-tertiary)]"
                  tabIndex="-1"
                >
                  {showLoginPassword ? <EyeSlashIcon /> : <EyeIcon />}
                </button>
              </div>
              <div className="flex items-center gap-2 mt-2">
                <input
                  type="checkbox"
                  id="rememberMe"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 rounded-md border-gray-300 focus:ring-[var(--color-accent)] cursor-pointer"
                  style={{ accentColor: 'var(--color-accent)' }}
                />
                <label htmlFor="rememberMe" className="text-sm font-medium select-none cursor-pointer text-[var(--text-secondary)]">
                  Remember me
                </label>
              </div>
              {error && <p className="text-sm font-semibold text-[var(--color-error)]">{error}</p>}
              <button
                type="submit"
                disabled={isAuthenticating}
                className={buttonClass({ variant: 'primary', size: 'lg', className: 'w-full mt-4' })}
              >
                {isAuthenticating ? <Spinner className="w-5 h-5 text-white" /> : 'Login'}
              </button>
              {role === 'owner' && forgotPassword}
            </form>
          </div>
        )}
      </div>
    </div>
  );
}