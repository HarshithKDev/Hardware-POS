import { useState, useRef, useEffect } from 'react';
import { supabase } from './supabaseClient';
import { useApp } from './AppContext';
import { Save, Upload, Eye, EyeOff, Edit2, Trash2, Volume2, VolumeX, SlidersHorizontal, Boxes, Store, FileSpreadsheet, Download } from 'lucide-react';
import { isAudioEnabled, setAudioEnabled, playScanSuccessSound } from './services/audio';
import { Spinner } from './SharedUI';
import PageTitleReset from './components/PageTitleReset';
import { logActivity } from './services/auditLog';
import { buttonClass } from './components/ui';
import { useLatest } from './hooks/useLatest';

export default function OwnerSettings() {
  const { shopSettings, setShopSettings, showAlert, setWarehouseDisabled } = useApp();
  const fileInputRef = useRef(null);

  const [isLoading, setIsLoading] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const profileFormRef = useRef(null);
  // Phones: the form is far below the button, so bring it into view (Save stays at the top)
  const startEditing = () => {
    setIsEditing(true);
    if (window.matchMedia?.('(max-width: 1023px)').matches) profileFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [formData, setFormData] = useState({
    shop_name: '',
    owner_name: '',
    shop_address: '',
    phone: '',
    upi_id: '',
    gstin: '',
    bill_footer: '',
    admin_email: ''
  });
  
  const [logoPreview, setLogoPreview] = useState(null);
  const [logoFile, setLogoFile] = useState(null);
  
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [showAddress, setShowAddress] = useState(true);
  const [showUpi, setShowUpi] = useState(true);
  const [disableWarehouse, setDisableWarehouse] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(() => isAudioEnabled());
  const [isExporting, setIsExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState('');

  // The page follows the saved settings, also when another device changes them. While the details
  // are being edited only the switches follow, so nothing half-typed is replaced.
  const isEditingRef = useLatest(isEditing);
  const editedFromRef = useRef(null); // the details the form was filled from
  useEffect(() => {
    if (shopSettings) {
      setDisableWarehouse(Boolean(
        shopSettings.disable_warehouse ??
        (localStorage.getItem(`disable_warehouse_${shopSettings.id}`) === 'true' ||
         localStorage.getItem('disable_warehouse') === 'true')
      ));
      if (shopSettings.sound_enabled !== undefined && shopSettings.sound_enabled !== null) {
        setSoundEnabled(Boolean(shopSettings.sound_enabled));
        setAudioEnabled(Boolean(shopSettings.sound_enabled));
      } else {
        setSoundEnabled(isAudioEnabled());
      }
      if (isEditingRef.current) return;
      editedFromRef.current = shopSettings;

      let addr = shopSettings.shop_address || '';
      let upi = shopSettings.upi_id || '';
      let sAddr = true;
      let sUpi = true;
      
      if (addr.startsWith('HIDDEN::')) {
        sAddr = false;
        addr = addr.substring(8);
      }
      if (upi.startsWith('HIDDEN::')) {
        sUpi = false;
        upi = upi.substring(8);
      }

      setFormData({
        shop_name: shopSettings.shop_name || '',
        owner_name: shopSettings.owner_name || '',
        shop_address: addr,
        phone: shopSettings.phone || '',
        upi_id: upi,
        gstin: shopSettings.gstin || '',
        bill_footer: shopSettings.bill_footer || '',
        admin_email: shopSettings.admin_email || ''
      });
      setShowAddress(sAddr);
      setShowUpi(sUpi);
      setLogoPreview(shopSettings.logo_url);
    }
  }, [shopSettings, isEditingRef]);

  const settingsRef = useLatest(shopSettings);
  // Turns a switch at once and saves it; if it can't be saved it goes back, with a message.
  // Returns whether it is on now as asked.
  const saveSwitch = async (column, checked, apply) => {
    apply(checked);
    if (!shopSettings?.id) return false;
    let error;
    try {
      ({ error } = await supabase.from('shop_settings').update({ [column]: checked }).eq('id', shopSettings.id));
    } catch (err) {
      error = err;
    }
    // A database without this column keeps the choice on this device only
    const noColumn = error && (error.code === '42703' || error.code === 'PGRST204');
    if (error && !noColumn) {
      apply(!checked);
      showAlert(`The change was not saved: ${error.message}`, "Couldn't save setting");
      return false;
    }
    const updated = { ...settingsRef.current, [column]: checked };
    try {
      localStorage.setItem('cached_shop_settings', JSON.stringify(updated));
    } catch { /* storage full */ }
    setShopSettings(updated);
    return true;
  };

  const handleToggleWarehouse = async (checked) => {
    const saved = await saveSwitch('disable_warehouse', checked, (value) => {
      setDisableWarehouse(value);
      setWarehouseDisabled?.(value);
      if (shopSettings?.id) {
        localStorage.setItem(`disable_warehouse_${shopSettings.id}`, String(value));
        localStorage.setItem('disable_warehouse', String(value));
      }
    });
    if (!saved) return;
    logActivity({ action: 'SETTINGS', itemName: 'Warehouse', changes: checked ? 'Warehouse turned OFF (stock goes straight to the store)' : 'Warehouse turned ON' });
    showAlert(
      checked
        ? "Warehouse turned off. New stock now goes straight to the store."
        : "Warehouse turned on. Stock is kept in the warehouse and moved to the store with Move to Store.",
      "success"
    );
  };

  const handleToggleSound = async (checked) => {
    if (checked) {
      setAudioEnabled(true);
      playScanSuccessSound();
    }
    const saved = await saveSwitch('sound_enabled', checked, (value) => {
      setSoundEnabled(value);
      setAudioEnabled(value);
    });
    if (!saved) return;
    logActivity({ action: 'SETTINGS', itemName: 'Scan sound', changes: `Scan sound turned ${checked ? 'ON' : 'OFF'}` });
    showAlert(checked ? "POS sound effects enabled (Scan & Checkout Audio)" : "POS sound effects muted", "success");
  };

  const handleDownloadCompleteData = async () => {
    if (isExporting) return;
    setIsExporting(true);
    setExportStatus('Connecting to database…');
    try {
      const { exportCompleteShopData } = await import('./services/dataExport');
      await exportCompleteShopData(shopSettings, (status) => {
        setExportStatus(status);
      });
      logActivity({ action: 'EXPORT', itemName: 'Business data', changes: 'Complete business data downloaded (Excel)' });
      showAlert(
        'Business data exported to Excel.',
        'Backup Downloaded'
      );
    } catch (err) {
      console.error('Export error:', err);
      showAlert(`Export failed: ${err.message || err}`, 'Export failed');
    } finally {
      setIsExporting(false);
      setExportStatus('');
    }
  };

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleLogoChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      if (file.size > 2 * 1024 * 1024) {
        showAlert('Logo must be under 2MB', 'error');
        return;
      }
      setLogoFile(file);
      setLogoPreview(URL.createObjectURL(file));
    }
  };

  const handleCancel = () => {
    setIsEditing(false);
    setPassword('');
    setConfirmPassword('');
    if (shopSettings) {
      editedFromRef.current = shopSettings;
      let addr = shopSettings.shop_address || '';
      let upi = shopSettings.upi_id || '';
      let sAddr = true;
      let sUpi = true;
      
      if (addr.startsWith('HIDDEN::')) {
        sAddr = false;
        addr = addr.substring(8);
      }
      if (upi.startsWith('HIDDEN::')) {
        sUpi = false;
        upi = upi.substring(8);
      }

      setFormData({
        shop_name: shopSettings.shop_name || '',
        owner_name: shopSettings.owner_name || '',
        shop_address: addr,
        phone: shopSettings.phone || '',
        upi_id: upi,
        gstin: shopSettings.gstin || '',
        bill_footer: shopSettings.bill_footer || '',
        admin_email: shopSettings.admin_email || ''
      });
      setShowAddress(sAddr);
      setShowUpi(sUpi);
      setDisableWarehouse(Boolean(
        shopSettings.disable_warehouse ??
        (localStorage.getItem(`disable_warehouse_${shopSettings.id}`) === 'true' ||
         localStorage.getItem('disable_warehouse') === 'true')
      ));
      setSoundEnabled(isAudioEnabled());
      setLogoPreview(shopSettings.logo_url);
      setLogoFile(null);
    }
  };

  const handleSave = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!formData.shop_name.trim() || !formData.owner_name.trim()) {
      return showAlert('Shop Name and Owner Name are required.', 'error');
    }

    if (password) {
      if (password.length < 6) return showAlert('Password must be at least 6 characters.', 'error');
      if (password !== confirmPassword) return showAlert('Passwords do not match.', 'error');
    }

    setIsLoading(true);
    try {
      const before = editedFromRef.current || shopSettings;
      let updatedLogoUrl = logoPreview ? before.logo_url : null;

      // 1. Upload Logo if changed
      if (logoFile) {
        const fileExt = logoFile.name.split('.').pop();
        const baseKey = (shopSettings.id || shopSettings.admin_email || 'logo').replace(/[^a-z0-9]/gi, '_');
        const fileName = `${baseKey}.${fileExt}`;
        const { error: uploadError } = await supabase.storage
          .from('shop-logos')
          .upload(fileName, logoFile, { cacheControl: '0', upsert: true });
        
        if (uploadError) throw new Error('Failed to upload logo: ' + uploadError.message);

        const { data: urlData } = supabase.storage.from('shop-logos').getPublicUrl(fileName);
        updatedLogoUrl = `${urlData.publicUrl}?t=${Date.now()}`;
      }

      // 2. Save only what was changed here, so a change made on another device meanwhile stays
      const form = {
        shop_name: formData.shop_name.trim(),
        owner_name: formData.owner_name.trim(),
        shop_address: formData.shop_address.trim() ? (!showAddress ? 'HIDDEN::' + formData.shop_address.trim() : formData.shop_address.trim()) : null,
        phone: formData.phone.trim() || null,
        upi_id: formData.upi_id.trim() ? (!showUpi ? 'HIDDEN::' + formData.upi_id.trim() : formData.upi_id.trim()) : null,
        gstin: (formData.gstin || '').trim().toUpperCase() || null,
        bill_footer: (formData.bill_footer || '').trim() || null,
        logo_url: updatedLogoUrl ?? null,
      };
      const updates = Object.fromEntries(Object.entries(form).filter(([k, v]) => (before[k] || null) !== v));
      const hasChanges = Object.keys(updates).length > 0;

      let savedRecord = { ...settingsRef.current };
      if (hasChanges) {
        const { data, error } = await supabase
          .from('shop_settings')
          .update(updates)
          .eq('id', shopSettings.id)
          .select()
          .single();
        if (error) throw error;
        savedRecord = { ...data };
      }
      savedRecord.disable_warehouse = disableWarehouse;
      savedRecord.sound_enabled = soundEnabled;

      // 3. The password last: if it is refused, the details above are still saved
      let passwordError = null;
      if (password) {
        ({ error: passwordError } = await supabase.auth.updateUser({ password }));
      }

      // Audit: which shop details changed (old -> new); the password itself is never logged
      {
        const LABELS = { shop_name: 'Shop name', owner_name: 'Owner name', shop_address: 'Address', phone: 'Phone', upi_id: 'UPI ID', gstin: 'GSTIN', bill_footer: 'Bill footer', logo_url: 'Logo' };
        const show = (v) => (v === null || v === undefined || v === '' ? '(empty)' : String(v).replace(/^HIDDEN::/, '(hidden on bill) ').replace(/\?t=\d+$/, ''));
        const diffs = Object.entries(LABELS)
          .filter(([k]) => k in updates)
          .map(([k, label]) => (k === 'logo_url' ? 'Logo changed' : `${label}: ${show(before[k])} → ${show(updates[k])}`));
        if (password && !passwordError) diffs.push('Owner password changed');
        if (diffs.length) logActivity({ action: 'SETTINGS', itemName: 'Shop details', changes: diffs.join(' | ') });
      }

      setAudioEnabled(soundEnabled);
      localStorage.setItem(`disable_warehouse_${shopSettings.id}`, String(disableWarehouse));
      localStorage.setItem('disable_warehouse', String(disableWarehouse));
      try {
        localStorage.setItem('cached_shop_settings', JSON.stringify(savedRecord));
      } catch (e) {
        console.error('Failed to update cached_shop_settings:', e);
      }
      setShopSettings(savedRecord);
      localStorage.setItem('owner_name', savedRecord.owner_name);
      setLogoFile(null);
      if (passwordError) {
        editedFromRef.current = savedRecord;
        throw new Error(`The password was not changed: ${passwordError.message}${hasChanges ? ' The shop details were saved.' : ''}`);
      }
      setPassword('');
      setConfirmPassword('');
      setIsEditing(false);
      showAlert('Shop profile saved.', 'success');

    } catch (error) {
      showAlert(error.message, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="w-full flex-1 flex flex-col animate-fade-in pb-12 lg:pb-0 bg-transparent">
      <div className="w-full mx-auto flex flex-col gap-4 lg:gap-3">

        {/* TOP BAR / PAGE HEADER */}
        <div className={`flex items-center justify-between pb-2.5 border-b border-[var(--border-light)] shrink-0 bg-[var(--bg-secondary)] ${isEditing ? 'max-lg:sticky max-lg:-top-3 max-lg:z-10 max-lg:pt-1' : ''}`}>
          <PageTitleReset
            title="Shop Settings"
          />
          <div className="flex items-center gap-2">
            {!isEditing ? (
              <button 
                type="button"
                onClick={startEditing}
                className={buttonClass({ variant: 'secondary', size: 'sm' })}
              >
                <Edit2 size={14} /> Edit Profile
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button 
                  type="button"
                  onClick={handleCancel}
                  className={buttonClass({ variant: 'secondary', size: 'sm' })}
                >
                  Cancel
                </button>
                <button 
                  type="button"
                  onClick={handleSave}
                  disabled={isLoading}
                  className={buttonClass({ variant: 'primary', size: 'sm' })}
                >
                  {isLoading ? (
                    <>Saving…</>
                  ) : (
                    <><Save size={14} /> <span>Save<span className="max-sm:hidden"> Changes</span></span></>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 2-COLUMN HORIZONTAL GRID */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-3 items-start">
          
          {/* ======================================================== */}
          {/* LEFT COLUMN: System Controls & "On and Off" Switches     */}
          {/* ======================================================== */}
          <div className="lg:col-span-5 flex flex-col gap-4 lg:gap-3">

            {/* SYSTEM TOGGLES PANEL */}
            <div 
              className="p-4 rounded-lg border shadow-sm flex flex-col gap-3 bg-[var(--bg-secondary)] border-[var(--border-light)]"
            >
              <div className="flex items-center gap-2 pb-2.5 border-b border-[var(--border-light)]">
                <div className="text-[var(--text-secondary)]">
                  <SlidersHorizontal size={14} />
                </div>
                <h2 className="text-xs font-semibold  text-[var(--text-primary)]">
                  Preferences
                </h2>
              </div>

              {/* Grouped clean toggles */}
              <div className="divide-y divide-[var(--border-light)]">
                {/* TOGGLE 1: WAREHOUSE BYPASS */}
                <div className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="text-[var(--text-secondary)] shrink-0">
                      <Boxes size={16} />
                    </div>
                    <div className="min-w-0">
                      <span className="text-sm font-semibold block text-[var(--text-primary)]">
                        No separate warehouse
                      </span>
                      <span className="text-xs text-[var(--text-tertiary)] block mt-0.5">
                        Turn on if all your stock is kept in the store. New stock then goes straight to the store.
                      </span>
                    </div>
                  </div>

                  <label className="tap-area relative inline-flex items-center cursor-pointer shrink-0 ml-2">
                    <input 
                      type="checkbox" 
                      checked={disableWarehouse} 
                      onChange={(e) => handleToggleWarehouse(e.target.checked)} 
                      aria-label="No separate warehouse (stock goes straight to the store)"
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-[var(--border-heavy)] peer-focus:outline-none peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-accent)] peer-focus-visible:[outline-style:solid] rounded-full peer peer-checked:bg-[var(--color-accent-solid)] peer-checked:after:translate-x-4 peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all cursor-pointer" />
                  </label>
                </div>

                {/* TOGGLE 2: POS AUDIO FEEDBACK */}
                <div className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="text-[var(--text-secondary)] shrink-0">
                      {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          Sounds
                        </span>
                        {soundEnabled && (
                          <button
                            type="button"
                            onClick={() => playScanSuccessSound()}
                            className={buttonClass({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}
                            title="Test scan sound"
                          >
                            <Volume2 size={11} className="text-[var(--color-accent)]" />
                            <span>Test</span>
                          </button>
                        )}
                      </div>
                      <span className="text-xs text-[var(--text-tertiary)] block mt-0.5">
                        Beep when an item is scanned and when a bill is completed
                      </span>
                    </div>
                  </div>

                  <label className="tap-area relative inline-flex items-center cursor-pointer shrink-0 ml-2">
                    <input 
                      type="checkbox" 
                      checked={soundEnabled} 
                      onChange={(e) => handleToggleSound(e.target.checked)} 
                      aria-label="POS sound effects"
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-[var(--border-heavy)] peer-focus:outline-none peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-accent)] peer-focus-visible:[outline-style:solid] rounded-full peer peer-checked:bg-[var(--color-accent-solid)] peer-checked:after:translate-x-4 peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all cursor-pointer" />
                  </label>
                </div>
              </div>
            </div>

            {/* BRANDING & LOGO CARD */}
            <div 
              className="p-4 rounded-lg border shadow-sm flex flex-col gap-3 bg-[var(--bg-secondary)] border-[var(--border-light)]"
            >
              <div className="flex items-center gap-2 pb-2.5 border-b border-[var(--border-light)]">
                <div className="text-[var(--text-secondary)]">
                  <Store size={14} />
                </div>
                <h2 className="text-xs font-semibold  text-[var(--text-primary)]">
                  Store Identity
                </h2>
              </div>

              <div className="flex items-center gap-3.5">
                <div 
                  className={`w-14 h-14 rounded-lg flex items-center justify-center border-2 overflow-hidden relative group transition-all shrink-0 ${
                    isEditing ? 'border-dashed cursor-pointer hover:border-[var(--color-accent)]' : 'border-solid'
                  }`}
                  style={{ borderColor: 'var(--border-medium)', backgroundColor: 'var(--bg-tertiary)' }}
                  onClick={() => isEditing && fileInputRef.current?.click()}
                >
                  {logoPreview ? (
                    <>
                      <img src={logoPreview} alt="Shop Logo" className="w-full h-full object-cover" />
                      {isEditing && (
                        <div className="absolute inset-0 bg-[var(--overlay-bg)] hidden group-hover:flex [@media(hover:none)]:flex items-center justify-center transition-all">
                          <Upload className="w-5 h-5 text-white" />
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex flex-col items-center opacity-60">
                      <Upload className="w-5 h-5 mb-0.5" />
                      <span className="text-2xs uppercase font-semibold">Logo</span>
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <h3 title={formData.shop_name || 'Your Shop'} className="font-semibold text-sm truncate text-[var(--text-primary)]">
                    {formData.shop_name || 'Your Shop'}
                  </h3>
                  <p className="text-xs truncate text-[var(--text-secondary)] mt-0.5">
                    Owner: {formData.owner_name || 'Administrator'}
                  </p>
                  
                  {isEditing ? (
                    <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="min-h-11 md:min-h-0 text-xs text-[var(--color-accent)] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Upload size={12} />
                        <span>Upload Logo</span>
                      </button>
                      {logoPreview && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setLogoFile(null);
                            setLogoPreview(null);
                          }}
                          className="text-xs text-[var(--color-error)] hover:text-[var(--color-error)] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 size={12} />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-[var(--text-secondary)] truncate max-w-full font-normal">
                      {formData.admin_email}
                    </p>
                  )}

                  <input 
                    type="file" 
                    ref={fileInputRef} 
                    className="hidden" 
                    accept="image/*" 
                    onChange={handleLogoChange}
                  />
                </div>
              </div>
            </div>

            {/* DATA BACKUP & EXPORT CARD */}
            <div 
              className="p-4 rounded-lg border shadow-sm flex flex-col gap-3 transition-all bg-[var(--bg-secondary)] border-[var(--border-light)]"
            >
              <div className="flex items-center justify-between pb-2.5 border-b border-[var(--border-light)]">
                <div className="flex items-center gap-2">
                  <div className="text-[var(--text-secondary)]">
                    <FileSpreadsheet size={14} />
                  </div>
                  <h2 className="text-xs font-semibold  text-[var(--text-primary)]">
                    Download Business Data
                  </h2>
                </div>
                <span className="px-2 py-0.5 text-2xs font-semibold uppercase rounded-md bg-[var(--bg-tertiary)] text-[var(--text-tertiary)] border border-[var(--border-medium)]">
                  XLSX
                </span>
              </div>

              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                One Excel file with separate sheets for products &amp; inventory, sales &amp; invoices, line items, returns, held carts, expenses, staff and activity logs.
              </p>

              {exportStatus && isExporting && (
                <div className="p-2.5 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--color-accent)]/30 flex items-center gap-2 text-xs text-[var(--color-accent)] font-semibold">
                  <Spinner className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{exportStatus}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleDownloadCompleteData}
                disabled={isExporting}
                className={buttonClass({ variant: 'primary', size: 'md', className: 'w-full mt-1' })}
              >
                {isExporting ? (
                  <>
                    <Spinner className="w-4 h-4 text-white" />
                    <span>Preparing Excel Backup…</span>
                  </>
                ) : (
                  <>
                    <Download size={14} />
                    <span>Download Complete Data</span>
                  </>
                )}
              </button>
            </div>

          </div>

          {/* ======================================================== */}
          {/* RIGHT COLUMN: Profile Editing & Shop Information         */}
          {/* ======================================================== */}
          <div className="lg:col-span-7 flex flex-col gap-4">
            <form ref={profileFormRef} onSubmit={handleSave} className="max-lg:scroll-mt-16 p-4 md:p-5 rounded-lg border shadow-sm flex flex-col gap-3.5 bg-[var(--bg-secondary)] border-[var(--border-light)]">
              
              <div className="flex items-center justify-between pb-2.5 border-b border-[var(--border-light)] shrink-0">
                <h2 className="text-xs font-semibold  text-[var(--text-primary)]">
                  Shop Profile & Billing Details
                </h2>
                {isEditing && (
                  <span className="px-2 py-0.5 text-2xs font-semibold uppercase rounded-md border bg-[var(--color-accent-solid)]/10 text-[var(--color-accent)] border-[var(--color-accent)]/20">
                    Editing Mode
                  </span>
                )}
              </div>

              {/* FORM FIELDS */}
              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="settings-shop-name" className="block text-2xs font-semibold mb-1 text-[var(--text-secondary)]">
                      Shop Name <span className="text-[var(--color-error)]">*</span>
                    </label>
                    <input 
                      type="text" 
                      id="settings-shop-name"
                      name="shop_name"
                      value={formData.shop_name}
                      onChange={handleInputChange}
                      disabled={!isEditing}
                      placeholder="e.g. Sri Lakshmi Hardware"
                      className={`w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20' : 'opacity-70 cursor-default'}`}
                      style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                      required
                    />
                  </div>

                  <div>
                    <label htmlFor="settings-owner-name" className="block text-2xs font-semibold mb-1 text-[var(--text-secondary)]">
                      Owner / Admin Name <span className="text-[var(--color-error)]">*</span>
                    </label>
                    <input 
                      type="text" 
                      id="settings-owner-name"
                      name="owner_name"
                      value={formData.owner_name}
                      onChange={handleInputChange}
                      disabled={!isEditing}
                      placeholder="e.g. Ramesh Kumar"
                      className={`w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20' : 'opacity-70 cursor-default'}`}
                      style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="settings-admin-email" className="block text-2xs font-semibold mb-1 text-[var(--text-secondary)]">
                    Registered Admin Email (Login ID)
                  </label>
                  <input 
                    id="settings-admin-email"
                    type="email" 
                    value={formData.admin_email}
                    disabled
                    className="w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors opacity-60 cursor-not-allowed font-sans"
                    style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="settings-phone" className="block text-2xs font-semibold mb-1 text-[var(--text-secondary)]">
                      Phone Number
                    </label>
                    <input 
                      type="tel" 
                      inputMode="tel"
                      autoComplete="tel"
                      id="settings-phone"
                      name="phone"
                      value={formData.phone}
                      onChange={handleInputChange}
                      disabled={!isEditing}
                      placeholder="e.g. +91 9876543210"
                      className={`w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20' : 'opacity-70 cursor-default'}`}
                      style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                    />
                  </div>

                  <div>
                    <div className="flex justify-between items-center mb-1">
                      <label htmlFor="settings-upi-id" className="block text-2xs font-semibold  text-[var(--text-secondary)]">
                        UPI ID (Digital Payment)
                      </label>
                      <label className="tap-area relative flex items-center gap-1.5 cursor-pointer">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">Show on Bill</span>
                        <input 
                          type="checkbox" 
                          checked={showUpi} 
                          onChange={(e) => setShowUpi(e.target.checked)} 
                          aria-label="Show UPI ID on bills"
                          disabled={!isEditing} 
                          className="accent-[var(--color-accent)] w-3.5 h-3.5 cursor-pointer" 
                        />
                      </label>
                    </div>
                    <input 
                      type="text" 
                      id="settings-upi-id"
                      name="upi_id"
                      value={formData.upi_id}
                      onChange={handleInputChange}
                      disabled={!isEditing}
                      placeholder="e.g. storename@upi"
                      className={`w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20' : 'opacity-70 cursor-default'}`}
                      style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="settings-gstin" className="block text-2xs font-semibold mb-1 text-[var(--text-secondary)]">
                      GSTIN (printed on bills)
                    </label>
                    <input
                      type="text"
                      id="settings-gstin"
                      name="gstin"
                      value={formData.gstin}
                      onChange={handleInputChange}
                      disabled={!isEditing}
                      maxLength={15}
                      placeholder="e.g. 29ABCDE1234F1Z5"
                      className={`w-full py-2 px-3 rounded-lg border outline-none text-sm uppercase transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20' : 'opacity-70 cursor-default'}`}
                      style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                    />
                  </div>
                  <div>
                    <label htmlFor="settings-bill-footer" className="block text-2xs font-semibold mb-1 text-[var(--text-secondary)]">
                      Bill Footer Message
                    </label>
                    <input
                      type="text"
                      id="settings-bill-footer"
                      name="bill_footer"
                      value={formData.bill_footer}
                      onChange={handleInputChange}
                      disabled={!isEditing}
                      maxLength={120}
                      placeholder="e.g. Thank you for shopping with us"
                      className={`w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20' : 'opacity-70 cursor-default'}`}
                      style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between items-center mb-1">
                    <label htmlFor="settings-shop-address" className="block text-2xs font-semibold  text-[var(--text-secondary)]">
                      Shop Address
                    </label>
                    <label className="tap-area relative flex items-center gap-1.5 cursor-pointer">
                      <span className="text-xs font-semibold text-[var(--text-secondary)]">Show on Bill</span>
                      <input 
                        type="checkbox" 
                        checked={showAddress} 
                        onChange={(e) => setShowAddress(e.target.checked)} 
                        aria-label="Show shop address on bills"
                        disabled={!isEditing} 
                        className="accent-[var(--color-accent)] w-3.5 h-3.5 cursor-pointer" 
                      />
                    </label>
                  </div>
                  <textarea 
                    id="settings-shop-address"
                    name="shop_address"
                    value={formData.shop_address}
                    onChange={handleInputChange}
                    disabled={!isEditing}
                    rows={2}
                    placeholder="Enter street address, city, state, postal code"
                    className={`w-full py-2 px-3 rounded-lg border outline-none text-sm transition-colors ${isEditing ? 'focus:ring-2 focus:ring-opacity-20 resize-none' : 'opacity-70 cursor-default resize-none'}`}
                    style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                  />
                </div>

                {/* PASSWORD SECTION (EDITING ONLY) */}
                {isEditing && (
                  <div className="pt-2 border-t border-[var(--border-light)]">
                    <label className="block text-2xs font-semibold mb-1.5 text-[var(--text-tertiary)]">
                      Change Password (Optional)
                    </label>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="relative">
                        <input 
                          type={showPassword ? "text" : "password"} 
                          placeholder="New password"
                          aria-label="New password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="w-full py-2 px-3 pr-8 rounded-lg border outline-none focus:ring-2 focus:ring-opacity-20 text-sm transition-colors"
                          style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                        />
                        <button 
                          type="button" 
                          onClick={() => setShowPassword(!showPassword)} 
                          aria-label={showPassword ? 'Hide new password' : 'Show new password'}
                          className="absolute right-2.5 top-2.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>

                      <div className="relative">
                        <input 
                          type={showConfirmPassword ? "text" : "password"} 
                          placeholder="Confirm password"
                          aria-label="Confirm new password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          className="w-full py-2 px-3 pr-8 rounded-lg border outline-none focus:ring-2 focus:ring-opacity-20 text-sm transition-colors"
                          style={{ backgroundColor: 'var(--bg-tertiary)', borderColor: 'var(--border-light)', color: 'var(--text-primary)', '--tw-ring-color': 'var(--color-accent)' }}
                        />
                        <button 
                          type="button" 
                          onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                          aria-label={showConfirmPassword ? 'Hide confirmed password' : 'Show confirmed password'} 
                          className="absolute right-2.5 top-2.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {showConfirmPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

            </form>

          </div>

        </div>
      </div>
    </div>
  );
}
