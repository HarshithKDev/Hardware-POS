import { Component } from 'react';
import { logActivity } from './services/auditLog';
import { buttonClass } from './components/ui';

// A page that keeps crashing writes one line, not one per attempt
const REPORT_AGAIN_AFTER_MS = 10 * 60 * 1000;
const reported = new Map();
const report = (error, page) => {
  const message = String(error?.message || error || 'Unknown error').slice(0, 300);
  const key = `${page}|${message}`;
  if (Date.now() - (reported.get(key) || 0) < REPORT_AGAIN_AFTER_MS) return;
  reported.set(key, Date.now());
  logActivity({ action: 'APP_ERROR', itemName: 'App problem', changes: `The ${page || 'app'} page stopped working: ${message}` });
};

/**
 * Catches a crash while drawing the screen and shows a message instead of a white page. The
 * crash is also written to the audit log, so the owner hears of it.
 *
 * Around the whole app:  <ErrorBoundary><App /></ErrorBoundary>
 * Around one page (the menus keep working): <ErrorBoundary page="Sales" resetKey={tab}>…
 * A change of resetKey clears the message.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[ErrorBoundary] Caught error:', error, errorInfo);
    report(error, this.props.page);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) this.handleTryAgain();
  }

  handleTryAgain = () => this.setState({ hasError: false, error: null });

  handleReload = () => {
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  render() {
    if (this.state.hasError && this.props.page) {
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center" role="alert">
          <h2 className="text-base font-semibold mb-1 text-[var(--text-primary)]">This page stopped working</h2>
          <p className="text-sm max-w-sm text-[var(--text-secondary)]">Your saved data is safe and the other pages still work. If it happens again, reload the app.</p>
          <p className="text-xs mt-3 max-w-sm break-words text-[var(--text-tertiary)]">{this.state.error?.message}</p>
          <div className="flex gap-3 mt-5">
            <button type="button" onClick={this.handleTryAgain} className={buttonClass({ variant: 'primary', size: 'md' })}>Try Again</button>
            <button type="button" onClick={this.handleReload} className={buttonClass({ variant: 'secondary', size: 'md' })}>Reload App</button>
          </div>
        </div>
      );
    }
    if (this.state.hasError) {
      return (
        <div
          className="w-full min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex flex-col items-center justify-center p-8 bg-[var(--bg-primary)] text-[var(--text-primary)]"
          role="alert"
          aria-live="assertive"
        >
          <div
            className="max-w-md w-full p-8 border bg-[var(--bg-secondary)] border-[var(--border-medium)]"
          >
            <h1 className="text-xl font-semibold mb-4">Something went wrong</h1>
            <p className="text-sm mb-6 text-[var(--text-secondary)]">
              An unexpected error occurred. Your data is safe — please reload the page to continue.
            </p>
            {this.state.error && (
              <pre
                className="text-xs p-3 mb-6 overflow-auto max-h-32 border bg-[var(--bg-tertiary)] border-[var(--border-light)] text-[var(--color-error)]"
              >
                {this.state.error.message}
              </pre>
            )}
            <button
              onClick={this.handleReload}
              className="w-full h-10 text-white text-sm font-semibold transition-colors bg-[var(--color-accent-solid)] hover:bg-[var(--color-accent-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] focus:ring-offset-1"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
