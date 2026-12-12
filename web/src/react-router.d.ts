import type { NavigateOptions, To } from "react-router";

// App uses BrowserRouter, where navigation is synchronous. React Router's
// shared types also cover the data routers, where navigate returns a promise.
declare module "react-router" {
  interface NavigateFunction {
    (to: To, options?: NavigateOptions): void;
    (delta: number): void;
  }
}
