import { Router } from "express";
import { requireAdmin } from "../../middleware/auth";
import { authRouter } from "./auth";
import { bookingsAdminRouter } from "./bookings";
import { membersRouter } from "./members";
import { providersRouter } from "./providers";
import { geoAdminRouter } from "./geo";
import { providerApplicationsAdminRouter } from "./providerApplications";
import { permissionsHandler, rolesRouter } from "./roles";
import { servicesAdminRouter } from "./services";
import { statsRouter } from "./stats";

export const adminRouter = Router();

// Login (public) and /me. Must come before requireAdmin below.
adminRouter.use(authRouter);

adminRouter.get("/permissions", ...permissionsHandler);
adminRouter.use("/stats", requireAdmin, statsRouter);
adminRouter.use("/bookings", requireAdmin, bookingsAdminRouter);
adminRouter.use("/providers", requireAdmin, providersRouter);
adminRouter.use("/geo", requireAdmin, geoAdminRouter);
adminRouter.use("/provider-applications", requireAdmin, providerApplicationsAdminRouter);
adminRouter.use("/services", requireAdmin, servicesAdminRouter);
adminRouter.use("/roles", requireAdmin, rolesRouter);
adminRouter.use("/members", requireAdmin, membersRouter);
