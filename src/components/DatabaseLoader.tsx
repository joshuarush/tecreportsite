import { useState, useEffect } from 'react';
import { onInitProgressChange, waitForInit, getDataManifest, formatBytes, type InitProgress } from '../lib/duckdb';

interface DatabaseLoaderProps {
  children: React.ReactNode;
}

export default function DatabaseLoader({ children }: DatabaseLoaderProps) {
  const [progress, setProgress] = useState<InitProgress>({ status: 'idle', error: null });
  const [downloadSize, setDownloadSize] = useState<number>(0);
  const [dataThrough, setDataThrough] = useState<string | null>(null);

  useEffect(() => {
    // Manifest gives us the data recency and the sum of published file sizes.
    // It is a reference point only: the browser now reads Parquet by range.
    getDataManifest().then(manifest => {
      if (!manifest) return;
      setDownloadSize(manifest.files.reduce((sum, f) => sum + f.size, 0));
      const s = String(manifest.data_through ?? '');
      if (s.length === 8) {
        const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
        setDataThrough(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
      }
    });

    // Start initialization
    waitForInit().catch(() => {
      // Error is handled by progress listener
    });

    // Listen for progress changes
    const unsubscribe = onInitProgressChange(setProgress);
    return unsubscribe;
  }, []);

  const sizeText = downloadSize > 0 ? `~${formatBytes(downloadSize)} published` : 'published size unavailable';

  if (progress.status === 'ready') {
    return <>{children}</>;
  }

  if (progress.status === 'error') {
    return (
      <div className="flex flex-col items-center justify-center py-20">
        <div className="text-red-500 mb-4">
          <svg className="w-16 h-16" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <h3 className="text-lg font-semibold text-slate-900 mb-2">Failed to Load Database</h3>
        <p className="text-slate-600 text-center max-w-md mb-4">
          {progress.error || 'An unexpected error occurred while loading the database.'}
        </p>
        <div className="flex gap-3">
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-texas-blue text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  // Get status message
  const getStatusMessage = () => {
    switch (progress.status) {
      case 'loading-wasm':
        return 'Loading database engine...';
      case 'checking-cache':
        return 'Checking data manifest...';
      case 'downloading':
        return progress.currentFile
          ? `Downloading ${progress.currentFile}...`
          : 'Downloading data...';
      case 'loading-data':
        return 'Preparing database...';
      default:
        return 'Initializing...';
    }
  };

  // Get subtitle
  const getSubtitle = () => {
    if (progress.status === 'downloading' && progress.downloadedBytes && progress.totalBytes) {
      return `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`;
    }
    if (progress.cached) return 'Loading the cached search engine; current results still need a connection.';
    if (progress.status === 'loading-wasm') {
      return 'Setting up the in-browser SQL engine...';
    }
    if (progress.status === 'checking-cache') {
      return 'Checking the published schema and range endpoint...';
    }
    return `Reads only the Parquet ranges needed for this query (published data: ${sizeText})`;
  };

  return (
    <div className="flex flex-col items-center justify-center py-20">
      {/* Progress circle */}
      <div className="relative mb-6">
        <svg className="w-24 h-24 transform -rotate-90">
          {/* Background circle */}
          <circle
            cx="48"
            cy="48"
            r="40"
            stroke="#e2e8f0"
            strokeWidth="8"
            fill="none"
          />
          {/* Progress circle */}
          <circle
            cx="48"
            cy="48"
            r="40"
            stroke="#002868"
            strokeWidth="8"
            fill="none"
            strokeLinecap="round"
            strokeDasharray={`${2 * Math.PI * 40}`}
            strokeDashoffset={`${2 * Math.PI * 40 * (1 - (progress.totalProgress || 0) / 100)}`}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </svg>
        {/* Percentage text */}
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="text-xl font-bold text-texas-blue">
            {progress.totalProgress || 0}%
          </span>
        </div>
      </div>

      {/* Status message */}
      <h3 className="text-lg font-semibold text-slate-900 mb-2">
        {getStatusMessage()}
      </h3>

      {/* Subtitle */}
      <p className="text-slate-500 text-sm text-center max-w-md mb-4">
        {getSubtitle()}
      </p>

      {/* File progress bar (when downloading) */}
      {progress.status === 'downloading' && progress.fileProgress !== undefined && (
        <div className="w-64 mb-4">
          <div className="flex justify-between text-xs text-slate-500 mb-1">
            <span>{progress.currentFile}</span>
            <span>{progress.fileProgress}%</span>
          </div>
          <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-texas-blue transition-[width] duration-150"
              style={{ width: `${progress.fileProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Data recency from manifest */}
      {dataThrough && (
        <p className="text-xs text-slate-400 mt-1">
          Data through {dataThrough}
        </p>
      )}
    </div>
  );
}
