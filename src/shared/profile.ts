import { z } from "zod";

export const DIET_OPTIONS = [
  { value: "veg", label: "Vegetarian" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "non-veg", label: "Non-vegetarian" },
  { value: "jain", label: "Jain" },
] as const;

export const ALLERGEN_OPTIONS = [
  { value: "peanut", label: "Peanuts" },
  { value: "tree_nut", label: "Tree nuts" },
  { value: "dairy", label: "Dairy" },
  { value: "gluten", label: "Gluten" },
  { value: "soy", label: "Soy" },
  { value: "egg", label: "Egg" },
  { value: "shellfish", label: "Shellfish" },
] as const;

export const CITY_OPTIONS = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export const MAX_BUDGET_RUPEES = 100000;

export const profileSchema = z.object({
  display_name: z
    .string()
    .trim()
    .max(80, "Keep your name under 80 characters.")
    .nullable()
    .optional(),
  diet_preference: z
    .enum(["veg", "eggetarian", "non-veg", "jain"])
    .nullable()
    .optional(),
  allergens: z
    .array(
      z.enum([
        "peanut",
        "tree_nut",
        "dairy",
        "gluten",
        "soy",
        "egg",
        "shellfish",
      ]),
    )
    .optional(),
  preferred_city: z.enum(CITY_OPTIONS).nullable().optional(),
  budget_rupees: z
    .number()
    .int("Enter a whole number of rupees.")
    .min(0, "Budget cannot be negative.")
    .max(MAX_BUDGET_RUPEES, "Budget is too large.")
    .nullable()
    .optional(),
  delivery_address: z
    .string()
    .trim()
    .max(240, "Keep your delivery address under 240 characters.")
    .nullable()
    .optional(),
  delivery_lat: z.number().min(-90).max(90).nullable().optional(),
  delivery_lng: z.number().min(-180).max(180).nullable().optional(),
});

export type ProfileValues = z.infer<typeof profileSchema>;
