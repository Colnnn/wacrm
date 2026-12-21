import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Sidebar } from "./sidebar";

const auth = vi.hoisted(() => ({ accountRole: "owner" }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-total-unread", () => ({ useTotalUnread: () => 0 }));
vi.mock("@/hooks/use-unread-notifications", () => ({ useUnreadNotifications: () => 0 }));
vi.mock("next/navigation", () => ({ usePathname: () => "/inbox" }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

it.each(["owner", "admin", "agent", "viewer"])(
  "shows Inbox without Pipelines in the sidebar and mobile drawer for %s",
  (accountRole) => {
    auth.accountRole = accountRole;
    for (const open of [false, true]) {
      const html = renderToStaticMarkup(<Sidebar open={open} />);
      expect(html).toContain('href="/inbox"');
      expect(html).not.toContain('href="/pipelines"');
    }
  },
);
