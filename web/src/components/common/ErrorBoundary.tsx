import { Component, type ErrorInfo, type ReactNode } from 'react';
import { withTranslation, type WithTranslation } from 'react-i18next';

type ErrorBoundaryProps = WithTranslation & {
  children: ReactNode;
};

type ErrorBoundaryState = {
  hasError: boolean;
  error: Error | null;
};

/**
 * Last-resort crash guard for the whole console. Without this, a single
 * render error on any page blanks the entire app (white screen) and the
 * user has no way back except a manual reload. With it, the gateway keeps
 * running and the user gets a readable fallback with a way out.
 *
 * Only getDerivedStateFromError runs during server rendering;
 * componentDidCatch additionally logs the component stack on the client.
 */
// Exported raw for unit tests: the streaming server renderer cannot exercise
// a boundary (it only recovers inside <Suspense>), so tests drive this class
// directly instead of through ReactDOMServer.
export class ErrorBoundaryInner extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('XinuGate console crashed:', error, info.componentStack);
  }

  handleReload = (): void => {
    window.location.reload();
  };

  handleGoHome = (): void => {
    this.setState({ hasError: false, error: null });
    window.location.hash = '#/';
  };

  render(): ReactNode {
    const { hasError, error } = this.state;
    const { children, t } = this.props;
    if (!hasError) {
      return children;
    }
    return (
      <div className="errorBoundary">
        <div className="errorBoundary-card" role="alert">
          <h1>{t('error_boundary.title')}</h1>
          <p>{t('error_boundary.message')}</p>
          {error != null ? <pre className="errorBoundary-detail">{error.message}</pre> : null}
          <div className="errorBoundary-actions">
            <button type="button" className="btn btn-primary" onClick={this.handleReload}>
              {t('error_boundary.reload')}
            </button>
            <button type="button" className="btn btn-secondary" onClick={this.handleGoHome}>
              {t('error_boundary.dashboard')}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export const ErrorBoundary = withTranslation()(ErrorBoundaryInner);
