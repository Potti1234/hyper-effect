import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { NavEntry } from "@hyper-effect/jellyware";

import { hasIcon } from "@/crease/behaviors/icon";
import { Icon, type IconName } from "@/crease/ui/icon";
import { Kbd } from "@/crease/ui/kbd";

import { type Member, TEAMS, firstName } from "../domain";
import { avatar, teamBadge } from "./icons";

/* The app shell: Linear's left sidebar and the frame around a page. Each
   page renders it (pages are separate programs; navigation is a page load),
   with the counts it keeps live, and the entries extensions add. */

export type NavCounts = Readonly<{ my: number; ENG: number; DES: number }>;

export type SidebarProps<Msg> = Readonly<{
  me: Member;
  /** The href of the page shown, to highlight its entry. */
  active: string;
  counts: NavCounts;
  /** New issue: a Message on pages that have the dialog, a link elsewhere. */
  onCreate: Readonly<{ message: Msg } | { href: string }>;
  /** Opens the command palette (Ctrl/Cmd+K). */
  onPalette?: Msg;
  /** Entries added by extensions, under "Extensions" (with the link to
   *  the workshop, where extensions are changed). */
  extensions: ReadonlyArray<NavEntry>;
  isDark: boolean;
  /** The theme switch; left out where the page has no Message for it. */
  onToggleTheme?: Msg;
}>;

export const VIEWS: ReadonlyArray<
  Readonly<{ href: string; label: string; icon: IconName }>
> = [
  {
    href: "/issues?label=bug&status=todo,in_progress,in_review",
    label: "Active bugs",
    icon: "circle-alert",
  },
  {
    href: "/issues?priority=1,2&status=backlog,todo,in_progress,in_review",
    label: "Urgent & high",
    icon: "zap",
  },
  {
    href: "/issues?assignee=none&status=backlog,todo",
    label: "Unassigned",
    icon: "user-round-x",
  },
];

const NAV_ITEM =
  "group flex h-7 w-full items-center gap-2 rounded-md px-2 text-[13px] font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground";

const ICON_BUTTON =
  "flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground";

const CREATE_BUTTON =
  "flex size-7 items-center justify-center rounded-md border bg-background text-foreground shadow-xs hover:bg-accent";

const navLink = <Msg>(
  h: Html.H<Msg>,
  config: Readonly<{
    href: string;
    label: string;
    icon: View.Content<Msg>;
    isActive: boolean;
    count?: number;
    indent?: boolean;
  }>,
) =>
  h.a
    .attrs({
      href: config.href,
      "aria-current": config.isActive ? "page" : undefined,
    })
    .class(
      NAV_ITEM,
      config.indent === true && "pl-7",
      config.isActive && "bg-sidebar-accent text-sidebar-foreground",
    )
    .children(
      h.span
        .class(
          "flex w-4 shrink-0 justify-center text-muted-foreground group-hover:text-sidebar-foreground",
        )
        .children(config.icon),
      h.span.class("flex-1 truncate").children(config.label),
      config.count === undefined || config.count === 0
        ? undefined
        : h.span
            .class("text-[11px] tabular-nums text-muted-foreground")
            .children(String(config.count)),
    );

const sectionHeading = <Msg>(h: Html.H<Msg>, label: string) =>
  h.div
    .class("px-2 pt-4 pb-1 text-[11px] font-medium text-muted-foreground")
    .children(label);

export const sidebar = <Msg>(h: Html.H<Msg>, props: SidebarProps<Msg>) => {
  const pencil = Icon(h, { name: "pencil", className: "size-3.5" });
  const createButton =
    "message" in props.onCreate
      ? h.button
          .attrs({
            type: "button",
            id: "sidebar-create",
            "aria-label": "New issue (C)",
            title: "New issue  C",
          })
          .class(CREATE_BUTTON)
          .on("click", props.onCreate.message)
          .children(pencil)
      : h.a
          .attrs({
            href: props.onCreate.href,
            "aria-label": "New issue (C)",
            title: "New issue  C",
          })
          .class(CREATE_BUTTON)
          .children(pencil);
  return h.aside
    .attrs({ id: "sidebar", "aria-label": "Sidebar" })
    .class(
      "flex h-screen w-60 shrink-0 flex-col border-r bg-sidebar px-2.5 py-2.5 text-sidebar-foreground",
    )
    .children(
      h.div.class("flex items-center gap-2 px-1 pb-2").children(
        h.div
          .class("flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1")
          .children(
            h.span
              .class(
                "flex size-[22px] items-center justify-center rounded-md bg-gradient-to-br from-indigo-500 to-violet-600 text-[11px] font-bold text-white",
              )
              .children("A"),
            h.span.class("truncate text-[13px] font-semibold").children("Acme"),
          ),
        props.onPalette === undefined
          ? undefined
          : h.button
              .attrs({
                type: "button",
                "aria-label": "Command menu (Ctrl+K)",
                title: "Command menu  Ctrl K",
              })
              .class(ICON_BUTTON)
              .on("click", props.onPalette)
              .children(Icon(h, { name: "search", className: "size-3.5" })),
        createButton,
      ),
      h.nav
        .attr("aria-label", "Main")
        .class("flex min-h-0 flex-1 flex-col overflow-y-auto")
        .children(
          navLink(h, {
            href: "/my-issues",
            label: "My issues",
            icon: Icon(h, { name: "circle-user", className: "size-4" }),
            isActive: props.active === "/my-issues",
            count: props.counts.my,
          }),
          navLink(h, {
            href: "/issues",
            label: "All issues",
            icon: Icon(h, { name: "layout-grid", className: "size-4" }),
            isActive: props.active === "/issues",
          }),
          navLink(h, {
            href: "/dashboards",
            label: "Dashboards",
            icon: Icon(h, { name: "layout-dashboard", className: "size-4" }),
            isActive: props.active === "/dashboards",
          }),
          sectionHeading(h, "Your teams"),
          TEAMS.flatMap((team) => [
            h.div
              .class("flex h-7 items-center gap-2 px-2 text-[13px] font-medium")
              .children(
                teamBadge(h, team.color, team.key.charAt(0)),
                h.span.class("truncate").children(team.name),
              ),
            navLink(h, {
              href: `/team/${team.key}`,
              label: "Issues",
              icon: Icon(h, { name: "list", className: "size-4" }),
              isActive: props.active === `/team/${team.key}`,
              count: props.counts[team.key],
              indent: true,
            }),
            navLink(h, {
              href: `/team/${team.key}?view=board`,
              label: "Board",
              icon: Icon(h, { name: "columns-3", className: "size-4" }),
              isActive: props.active === `/team/${team.key}?view=board`,
              indent: true,
            }),
          ]),
          sectionHeading(h, "Views"),
          VIEWS.map((view) =>
            navLink(h, {
              href: view.href,
              label: view.label,
              icon: Icon(h, { name: view.icon, className: "size-4" }),
              isActive: props.active === view.href,
            }),
          ),
          sectionHeading(h, "Extensions"),
          props.extensions.map((entry) =>
            navLink(h, {
              href: entry.href,
              label: entry.label,
              // An extension names its icon; an unknown name gets a placeholder.
              icon: Icon(h, {
                name: hasIcon(entry.icon) ? entry.icon : "circle-question-mark",
                className: "size-4",
              }),
              isActive: props.active === entry.href,
            }),
          ),
          navLink(h, {
            href: "/extensions",
            label: "Manage extensions",
            icon: Icon(h, { name: "blocks", className: "size-4" }),
            isActive: props.active === "/extensions",
          }),
        ),
      h.div.class("flex items-center gap-2 border-t px-1 pt-2.5").children(
        avatar(h, props.me, "md"),
        h.span
          .class("min-w-0 flex-1 truncate text-[13px] font-medium")
          .children(firstName(props.me.name)),
        props.onToggleTheme === undefined
          ? undefined
          : h.button
              .attrs({
                type: "button",
                id: "theme-toggle",
                "aria-label": props.isDark
                  ? "Use light theme"
                  : "Use dark theme",
                title: props.isDark ? "Light theme" : "Dark theme",
              })
              .class(ICON_BUTTON)
              .on("click", props.onToggleTheme)
              .children(
                Icon(h, {
                  name: props.isDark ? "sun" : "moon",
                  className: "size-3.5",
                }),
              ),
        // Signing out is a navigation (a form post), not an event.
        h.form.attrs({ method: "post", action: "/logout" }).children(
          h.button
            .attrs({
              type: "submit",
              "aria-label": "Sign out",
              title: "Sign out",
            })
            .class(ICON_BUTTON)
            .children(Icon(h, { name: "log-out", className: "size-3.5" })),
        ),
      ),
    );
};

/** Kbd's own classes with the hint's size (classes are not merged, so the
 *  overridden ones are left out rather than competing). */
const HINT_KBD = {
  root: "pointer-events-none inline-flex h-[18px] min-w-[18px] items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-[11px] font-medium text-muted-foreground select-none",
  group: "inline-flex items-center gap-1",
};

/** A key hint, as Linear shows next to actions. */
export const hint = <Msg>(h: Html.H<Msg>, ...keys: ReadonlyArray<string>) =>
  h.span
    .class("inline-flex gap-0.5")
    .children(keys.map((key) => Kbd(h, { children: [key] }, HINT_KBD)));
