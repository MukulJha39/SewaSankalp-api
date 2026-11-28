import { Schema, model } from "mongoose";
import { ALL_PERMISSIONS } from "../config/permissions";

const roleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 50 },
    // Lower-cased copy of name, for case-insensitive uniqueness.
    nameKey: { type: String, required: true, unique: true },
    description: { type: String, trim: true, maxlength: 200, default: "" },
    permissions: { type: [{ type: String, enum: ALL_PERMISSIONS }], default: [] },
    // Super Admin: implicitly has every permission (including future ones).
    isSuperAdmin: { type: Boolean, default: false },
    // System roles can't be edited or deleted from the panel.
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true, versionKey: false },
);

roleSchema.pre("validate", function () {
  if (this.name) this.nameKey = this.name.trim().toLowerCase();
});

export const Role = model("Role", roleSchema);
