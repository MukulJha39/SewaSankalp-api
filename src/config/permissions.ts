/**
 * Every permission the admin panel understands. Roles store a subset of these keys.
 * The Super Admin role bypasses this list entirely and always has everything.
 */
export const PERMISSION_CATALOG = [
  {
    group: "Dashboard",
    items: [{ key: "dashboard.view", label: "View dashboard", description: "See request counts and recent activity" }],
  },
  {
    group: "Customer requests",
    items: [
      { key: "bookings.view", label: "View requests", description: "See booking requests and customer details" },
      {
        key: "bookings.approve",
        label: "Approve & assign",
        description: "Approve or reject requests, assign service providers, mark jobs complete",
      },
    ],
  },
  {
    group: "Service providers",
    items: [
      { key: "providers.view", label: "View providers", description: "See the list of service providers" },
      { key: "providers.manage", label: "Manage providers", description: "Add, edit and deactivate providers" },
    ],
  },
  {
    group: "Provider applications",
    items: [
      {
        key: "applications.view",
        label: "View applications",
        description: "See people applying to become providers, including their Aadhaar and selfie photos",
      },
      {
        key: "applications.review",
        label: "Review applications",
        description: "Approve, put on hold or reject applications and send the applicant a remark",
      },
    ],
  },
  {
    group: "Services",
    items: [
      { key: "services.view", label: "View services", description: "See the service catalog" },
      { key: "services.manage", label: "Manage services", description: "Edit prices, add or hide services" },
    ],
  },
  {
    group: "Team & access",
    items: [
      { key: "members.view", label: "View members", description: "See admin team members" },
      { key: "members.manage", label: "Manage members", description: "Add members, change their role, deactivate them" },
      { key: "roles.view", label: "View roles", description: "See roles and their permissions" },
      { key: "roles.manage", label: "Manage roles", description: "Create, edit and delete roles" },
    ],
  },
] as const;

export type Permission = (typeof PERMISSION_CATALOG)[number]["items"][number]["key"];

export const ALL_PERMISSIONS: Permission[] = PERMISSION_CATALOG.flatMap((g) => g.items.map((i) => i.key));

export const SUPER_ADMIN_ROLE_NAME = "Super Admin";
