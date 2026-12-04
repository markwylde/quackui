import { Route, Routes, useLocation } from "react-router";
import { RequireAuth, useUnauthorizedRedirect } from "./auth";
import { useSessionCommands } from "./browser/session";
import { isEmbedPath } from "./components/embed/embed";
import { isSharePath } from "./components/share/share";
import { ChangePasswordPage } from "./pages/ChangePasswordPage";
import { EmbedPage } from "./pages/EmbedPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { LoginPage } from "./pages/LoginPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { SharePage } from "./pages/SharePage";
import { Shell } from "./shell/Shell";

/**
 * Sign-in, then the desktop window. The window reads every address itself (File pages and
 * documents), so it is one catch-all route keyed by user: signing in as someone else starts a
 * fresh workspace. Until a required password change is made, the change page stands in for it.
 */
export function App() {
  const { pathname } = useLocation();
  // Outside sign-in and everything that asks who is signed in.
  if (isSharePath(pathname)) return <SharePage />;
  if (isEmbedPath(pathname)) return <EmbedPage />;
  return <SignedIn />;
}

function SignedIn() {
  useUnauthorizedRedirect();
  useSessionCommands();
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route
        path="/*"
        element={
          <RequireAuth>
            {(user) =>
              user.mustChangePassword ? (
                <ChangePasswordPage key={user.id} user={user} />
              ) : (
                <Shell key={user.id} user={user} />
              )
            }
          </RequireAuth>
        }
      />
    </Routes>
  );
}
