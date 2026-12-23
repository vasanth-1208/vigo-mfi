import React, { useState, useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MapPin, X, Crosshair, ExternalLink, Loader2, Save } from 'lucide-react';
import { api } from '../services/api';
import { formatShortCustomerId } from '../utils/loanNumber';
import {
  buildGoogleMapsUrl,
  captureFastGps,
  formatLocationText,
  parseLocationInput,
  prewarmGpsLocation,
  promptGpsErrorCard
} from '../utils/location';

interface LocationInputFieldProps {
  value: string;
  onChange: (val: string) => void;
  label?: string;
  required?: boolean;
  dark?: boolean;
  captureLabel?: string;
  placeholder?: string;
}

export const LocationInputField: React.FC<LocationInputFieldProps> = ({
  value,
  onChange,
  label = 'Customer Location (Lat, Lng)',
  required = false,
  dark = false,
  captureLabel = 'Add Location',
  placeholder = 'e.g. 10.6589, 77.0087 or map link'
}) => {
  const [capturing, setCapturing] = useState(false);
  const [gpsErr, setGpsErr] = useState('');
  const parsed = parseLocationInput(value);

  const handleCaptureGps = async () => {
    setGpsErr('');
    setCapturing(true);
    try {
      const loc = await captureFastGps(6000);
      onChange(formatLocationText(loc));
    } catch (err: any) {
      const msg = err?.message || 'Unable to get GPS location. Please allow Location permission or type coordinates.';
      setGpsErr(msg);
      void promptGpsErrorCard({
        title: 'Unable to Capture GPS',
        message: msg,
        code: Number(err?.code || 0) || undefined
      });
    } finally {
      setCapturing(false);
    }
  };

  return (
    <div>
      {label && (
        <label
          className={`block text-[10px] font-bold uppercase tracking-wider mb-1 ${
            dark ? 'text-emerald-200' : 'text-stone-700'
          }`}
        >
          {label} {required && <span className={dark ? 'text-rose-400' : 'text-rose-500'}>*</span>}
        </label>
      )}
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={value}
          onChange={(e) => {
            setGpsErr('');
            onChange(e.target.value);
          }}
          placeholder={placeholder}
          className={`flex-1 min-w-0 rounded-xl px-3 py-2 text-xs font-mono focus:outline-none ${
            dark
              ? 'bg-[#0d1d14] border border-emerald-950/80 text-emerald-100 placeholder-stone-600 focus:border-emerald-500'
              : 'bg-white border border-[#cde0d3] text-stone-900 placeholder-stone-400 focus:border-emerald-600'
          }`}
        />
        <button
          type="button"
          onClick={handleCaptureGps}
          disabled={capturing}
          title="Capture current GPS coordinates"
          className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-[11px] font-bold border transition cursor-pointer shrink-0 disabled:opacity-50 ${
            dark
              ? 'bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-200 border-emerald-700/60'
              : 'bg-sky-50 hover:bg-sky-100 text-sky-800 border-sky-300'
          }`}
        >
          {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crosshair className="w-3.5 h-3.5" />}
          <span>{capturing ? 'GPS...' : captureLabel}</span>
        </button>
        {parsed && (
          <a
            href={buildGoogleMapsUrl(parsed)}
            target="_blank"
            rel="noopener noreferrer"
            title="Open location in Google Maps"
            className={`inline-flex items-center justify-center p-2 rounded-xl border transition shrink-0 ${
              dark
                ? 'bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 border-emerald-700/60'
                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-300'
            }`}
          >
            <MapPin className="w-3.5 h-3.5" />
          </a>
        )}
      </div>
      {gpsErr && <p className="text-[10px] font-semibold text-rose-500 mt-1">{gpsErr}</p>}
      {!gpsErr && value.trim() && !parsed && (
        <p className="text-[10px] font-semibold text-rose-500 mt-1">
          Enter valid coordinates like 10.6589, 77.0087 or a Google Maps link.
        </p>
      )}
    </div>
  );
};

interface CustomerLocationModalProps {
  customer: {
    _id: string;
    name?: string;
    customerId?: string;
    location?: { lat?: number; lng?: number } | null;
  } | null;
  onClose: () => void;
  onSaved?: () => void;
}

export const CustomerLocationModal: React.FC<CustomerLocationModalProps> = ({ customer, onClose, onSaved }) => {
  const queryClient = useQueryClient();
  const [locInput, setLocInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    if (customer) {
      setLocInput(formatLocationText(customer.location));
      setErrorMsg('');
      prewarmGpsLocation();
    }
  }, [customer]);

  const mutation = useMutation({
    mutationFn: (payload: { id: string; location: { lat: number; lng: number } | null }) =>
      api.updateCustomer(payload.id, { location: payload.location }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customersList'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['loan'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      onSaved?.();
      onClose();
    },
    onError: (err: any) => {
      setErrorMsg(err?.message || 'Failed to update customer location.');
    }
  });

  if (!customer) return null;

  const parsed = parseLocationInput(locInput);

  const handleCapture = async () => {
    setErrorMsg('');
    setCapturing(true);
    try {
      const gps = await captureFastGps(6000);
      setLocInput(formatLocationText(gps));
    } catch (err: any) {
      const msg = err?.message || 'Failed to capture GPS coordinates. Check Location permissions.';
      setErrorMsg(msg);
      void promptGpsErrorCard({
        title: 'Unable to Capture GPS',
        message: msg,
        code: Number(err?.code || 0) || undefined
      });
    } finally {
      setCapturing(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const trimmed = locInput.trim();
    if (!trimmed) {
      mutation.mutate({ id: customer._id, location: null });
      return;
    }
    if (!parsed) {
      setErrorMsg('Invalid coordinates. Enter format "lat, lng" (e.g. 10.6589, 77.0087) or paste a Google Maps link.');
      return;
    }
    mutation.mutate({ id: customer._id, location: parsed });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-[#fffdfa] dark:bg-[#102218] border border-[#cde0d3] dark:border-[#244733] rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
        <div className="px-5 py-3.5 bg-[#edf5ef] dark:bg-[#173122] border-b border-[#dcebe0] dark:border-[#244733] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-sky-700 dark:text-sky-400" />
            <div>
              <h3 className="text-sm font-black text-stone-900 dark:text-white">Edit Customer Location</h3>
              <p className="text-[11px] font-medium text-stone-600 dark:text-stone-400">
                {customer.name || 'Customer'}{customer.customerId ? ` (${formatShortCustomerId(customer.customerId)})` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-[#dcebe0] dark:hover:bg-[#1c3b29] text-stone-600 dark:text-stone-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-3 text-xs">
          <div className="space-y-1.5">
            <label className="block font-bold text-stone-800 dark:text-stone-200">
              Coordinates (Latitude, Longitude or Google Maps URL)
            </label>
            <input
              type="text"
              value={locInput}
              onChange={(e) => {
                setErrorMsg('');
                setLocInput(e.target.value);
              }}
              placeholder="e.g. 10.65891, 77.00874"
              className="w-full px-3 py-2 bg-white dark:bg-[#0d1d14] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCapture}
              disabled={capturing}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-300 transition cursor-pointer disabled:opacity-50"
            >
              {capturing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crosshair className="w-3.5 h-3.5" />}
              <span>{capturing ? 'Capturing GPS...' : 'Use Current GPS Location'}</span>
            </button>

            {parsed && (
              <a
                href={buildGoogleMapsUrl(parsed)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Test in Maps</span>
              </a>
            )}
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold text-[11px]">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-[#dcebe0] dark:border-[#244733]">
            {locInput.trim() ? (
              <button
                type="button"
                onClick={() => setLocInput('')}
                className="px-3 py-1.5 rounded-lg text-[11px] font-bold text-rose-700 hover:bg-rose-50 border border-rose-200 transition cursor-pointer"
              >
                Clear
              </button>
            ) : <span />}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl font-bold text-stone-700 dark:text-stone-300 bg-[#edf5ef] dark:bg-[#173122] hover:bg-[#dcebe0] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={mutation.isPending}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-black bg-emerald-700 hover:bg-emerald-600 text-white transition cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{mutation.isPending ? 'Saving...' : 'Save Location'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
