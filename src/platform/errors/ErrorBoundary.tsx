import { Component, type ErrorInfo, type ReactNode } from "react";
import { capture } from "./report";

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    capture(error, "ui:boundary", "boundary", {
      componentStack: info.componentStack ?? "",
    });
  }

  render() {
    if (this.state.failed) {
      return (
        <div role="alert" style={{ padding: 16, fontSize: 13 }}>
          <p>Something broke here.</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
