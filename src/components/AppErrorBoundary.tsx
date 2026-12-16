import React from 'react';

interface ErrorBoundaryProps {
  name?: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  stack: string;
}

export class AppErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '', stack: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const err = error instanceof Error ? error : new Error(String(error));
    return {
      hasError: true,
      message: err.message || 'An unexpected error occurred.',
      stack: err.stack || '',
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    // Log for diagnostics without crashing the rest of the application
    console.error(`[${this.props.name || 'App'}] Unhandled UI error:`, error, info.componentStack);
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '', stack: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex-1 min-h-[240px] flex items-center justify-center p-6 bg-[#f4f6fa] dark:bg-[#0f172a] text-[#141b26] dark:text-slate-100">
        <div className="max-w-lg w-full rounded-lg border border-red-300 dark:border-red-800 bg-white dark:bg-[#161f2e] p-5 shadow-sm space-y-3">
          <div className="text-[15px] font-semibold text-red-700 dark:text-red-400">
            {this.props.name ? `${this.props.name} recovered from an error` : 'Application recovered from an error'}
          </div>
          <p className="text-[12.5px] text-[#4b586e] dark:text-slate-300 break-words">
            {this.state.message}
          </p>
          {this.state.stack && (
            <pre className="max-h-36 overflow-auto rounded bg-[#f8fafc] dark:bg-slate-900 border border-[#e2e8f0] dark:border-slate-700 p-2 text-[11px] font-mono-num text-[#475569] dark:text-slate-400 whitespace-pre-wrap">
              {this.state.stack.split('\n').slice(0, 6).join('\n')}
            </pre>
          )}
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-3.5 py-1.5 rounded bg-[#0891b2] hover:bg-[#0e7490] text-white text-[12.5px] font-semibold cursor-pointer"
            >
              Retry {this.props.name || 'App'}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3.5 py-1.5 rounded bg-[#f8fafc] dark:bg-slate-800 hover:bg-[#eef2f7] dark:hover:bg-slate-700 border border-[#cbd5e1] dark:border-slate-600 text-[12.5px] font-medium cursor-pointer"
            >
              Reload App
            </button>
          </div>
        </div>
      </div>
    );
  }
}
