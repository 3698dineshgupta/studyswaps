import { Armchair, Bike, BookOpen, FlaskConical, Home, Laptop, Package, Shirt, Sprout, type LucideIcon } from 'lucide-react';

export interface CategoryMeta {
  Icon: LucideIcon;
  /** Soft tint classes for the icon tile */
  tint: string;
  /** Pastel field + ink for the big category tile on the shop front. */
  field: string;
  /** Short line under the name on category cards */
  blurb: string;
}

/**
 * One source of truth for category icons/colours (header pills, home tiles, filters).
 *
 * The tiles are pastel on purpose. Violet, sun and grass are spoken for — brand/interactive, the
 * single attention colour, and money — so if the nine categories were saturated too, nothing on the
 * screen would be louder than anything else. At the 50/100 step they read as nine distinct places
 * without ever out-shouting a price or an Add button.
 */
export const CATEGORY_META: Record<string, CategoryMeta> = {
  books: { Icon: BookOpen, tint: 'bg-sky-50 text-sky-600 group-hover:bg-sky-100', field: 'from-sky-100 to-sky-50 text-sky-700', blurb: 'Textbooks & notes' },
  electronics: { Icon: Laptop, tint: 'bg-violet-50 text-violet-600 group-hover:bg-violet-100', field: 'from-violet-100 to-violet-50 text-violet-700', blurb: 'Laptops, phones, gadgets' },
  furniture: { Icon: Armchair, tint: 'bg-amber-50 text-amber-600 group-hover:bg-amber-100', field: 'from-amber-100 to-amber-50 text-amber-700', blurb: 'Desks, chairs, shelves' },
  clothing: { Icon: Shirt, tint: 'bg-rose-50 text-rose-600 group-hover:bg-rose-100', field: 'from-rose-100 to-rose-50 text-rose-700', blurb: 'Uniforms & casual wear' },
  bicycles: { Icon: Bike, tint: 'bg-cyan-50 text-cyan-600 group-hover:bg-cyan-100', field: 'from-cyan-100 to-cyan-50 text-cyan-700', blurb: 'City & mountain bikes' },
  'hostel-items': { Icon: Home, tint: 'bg-orange-50 text-orange-600 group-hover:bg-orange-100', field: 'from-orange-100 to-orange-50 text-orange-700', blurb: 'Room & kitchen essentials' },
  'lab-equipment': { Icon: FlaskConical, tint: 'bg-teal-50 text-teal-600 group-hover:bg-teal-100', field: 'from-teal-100 to-teal-50 text-teal-700', blurb: 'Instruments & tools' },
  'agricultural-equipment': { Icon: Sprout, tint: 'bg-emerald-50 text-emerald-600 group-hover:bg-emerald-100', field: 'from-emerald-100 to-emerald-50 text-emerald-700', blurb: 'Farm & garden tools' },
  other: { Icon: Package, tint: 'bg-slate-100 text-slate-600 group-hover:bg-slate-200', field: 'from-slate-100 to-slate-50 text-slate-700', blurb: 'Everything else' },
};

export const categoryMeta = (slug: string): CategoryMeta => CATEGORY_META[slug] ?? CATEGORY_META.other;
