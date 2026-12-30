import { Component, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';

import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ConfirmationService, MessageService } from 'primeng/api';

import { firstValueFrom, of } from 'rxjs';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  filter,
  switchMap,
  tap,
} from 'rxjs/operators';

import { environment } from '../../../../environments/environment';
import { ApiService } from '../../../services/api.service';
import { WhatsappService } from '../../../services/whatsapp.service';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Dialog } from 'primeng/dialog';

import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { InputTextModule } from 'primeng/inputtext';
import { Textarea } from 'primeng/textarea';
import { FloatLabelModule } from 'primeng/floatlabel';
import { DatePickerModule } from 'primeng/datepicker';
import { SelectModule } from 'primeng/select';
import {
  COUNTRIES,
  Country,
  DEFAULT_COUNTRY_ISO,
} from '../../feedback/countries';
import { AuthService } from '../../../services/auth.service';
import { CustomerCartService } from '../../../services/customercart/customerCart.service';

// ─────────────────────────────────────────────
// Constants & helpers
// ─────────────────────────────────────────────
const CART_KEY = 'savedItems'; // same key the product-details page saves to
const INVOICE_DRAFT_KEY = 'invoiceDraft';
const DEFAULT_GST_RATE = 3; // %, used only when an item has no saved gst_rate

/** Brand logo for the PDF (file in /public, served from the app root) */
const PDF_LOGO_PATH = 'rkj-logo-c.png';
const PDF_LOGO_MAX_H = 14; // mm
const PDF_LOGO_MAX_W = 50; // mm

const num = (v: any): number => +v || 0;
const round2 = (v: number): number =>
  Math.round((num(v) + Number.EPSILON) * 100) / 100;
const normCode = (v: any): string =>
  String(v ?? '')
    .trim()
    .toUpperCase();
const titleCase = (s: string) =>
  (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const sumOf = <T>(list: T[], pick: (r: T) => number): number =>
  list.reduce((t, r) => t + num(pick(r)), 0);

// ─────────────────────────────────────────────
// View model of one cart piece
// ─────────────────────────────────────────────
interface Line {
  label: string;
  weight: number;
  pcs: number;
  amount: number;
}

/** Diamond or colour-stone block */
interface Group {
  title: string;
  rows: Line[];
  weight: number;
  pcs: number;
  avgRate: number;
  amount: number; // before discount
  discount: number;
  discountPercent: number; // applied discount % of the value
  net: number; // after discount
}

interface CartCard {
  item: any;
  code: string;
  title: string;
  summary: string;

  // ── prices ──
  listPrice: number; // before discount, inc. GST
  beforeDiscount: number; // before discount, excl. GST
  discount: number; // piece discount, before GST
  discountPercent: number; // piece discount as % of the value before discount
  taxable: number; // after discount, excl. GST
  gstRate: number; // % (e.g. 3)
  gst: number; // GST amount in ₹ (after discount)
  amount: number; // payable, inc. GST

  metal: {
    karat: string;
    colour: string;
    purity: number | null;
    netWt: number;
    grossWt: number;
    rate: number;
    amount: number;
  };
  making: {
    kind: 'percent' | 'fixed' | 'none';
    percent: number; // making % before discount (e.g. 18)
    effectivePercent: number; // making % after discount (e.g. 10)
    amount: number;
    discount: number;
    discountPercent: number; // applied discount % (e.g. 8)
  };
  groups: Group[];
}

// ── Customer form rules ──
const MOBILE_REGEX = /^[6-9]\d{9}$/; // India: 10 digits, starts with 6-9
const OTHER_PHONE_REGEX = /^\d{4,15}$/; // other countries: 4 to 15 digits
const PAN_REGEX = /^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/; // uppercased on submit
const INDIA_ISO = 'IN';

/** Phone validators depend on the selected country */
const phoneValidators = (iso: string) => [
  Validators.required,
  Validators.pattern(iso === INDIA_ISO ? MOBILE_REGEX : OTHER_PHONE_REGEX),
];

export interface CustomerDetails {
  name: string;
  country_code: string; // dial code, e.g. "+91"
  contact_number: string; // national number only, digits
  address: string;
  dob: string; // "YYYY-MM-DD" or ""
  anniversary: string; // "YYYY-MM-DD" or ""
  pan: string;
}

/** Form fields that the mobile-number lookup can fill in */
type AutoField = 'name' | 'address' | 'pan' | 'dob' | 'anniversary';
const AUTO_FIELDS: AutoField[] = [
  'name',
  'address',
  'pan',
  'dob',
  'anniversary',
];

/** "YYYY-MM-DD" -> local Date (no time-zone shift); anything else -> null */
const fromIsoDate = (v: any): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
};

/** Local date -> "YYYY-MM-DD" (avoids the one-day shift that toISOString() can cause) */
const toIsoDate = (d: Date | null): string =>
  d
    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    : '';

function makeGroup(
  title: string,
  rows: Line[],
  discount: number,
  savedNet?: any,
  savedPercent?: number,
): Group | null {
  if (!rows.length) return null;
  const weight = sumOf(rows, (r) => r.weight);
  const amount = sumOf(rows, (r) => r.amount);
  return {
    title,
    rows,
    weight,
    pcs: sumOf(rows, (r) => r.pcs),
    avgRate: weight > 0 ? amount / weight : 0,
    amount,
    discount,
    // % typed on the details page, else worked out from the ₹ discount
    discountPercent: round2(
      savedPercent && savedPercent > 0
        ? savedPercent
        : amount > 0
          ? (discount / amount) * 100
          : 0,
    ),
    // prefer the total saved by the details page, else calculate it
    net:
      savedNet !== undefined && savedNet !== null
        ? num(savedNet)
        : amount - discount,
  };
}

function buildCard(item: any): CartCard {
  // ── Diamonds & stones ──
  const diaRows: Line[] = (item.diamonds || []).map((d: any) => ({
    label: [d.shape, [d.colour, d.clarity].filter(Boolean).join(' ')]
      .filter(Boolean)
      .join(' · '),
    weight: num(d.diamond_weight ?? d.dia_wt),
    pcs: num(d.diamond_pieces ?? d.diamond_pcs),
    amount: num(d.diamond_amount ?? d.dia_amt),
  }));
  const stoneRows: Line[] = (item.stones || []).map((s: any) => ({
    label: s.stone_type ?? s.type ?? '',
    weight: num(s.stone_weight ?? s.stone_wt),
    pcs: num(s.stone_pieces ?? s.stone_pcs),
    amount: num(s.stone_amount ?? s.stone_amt ?? s.stone_sale_amount),
  }));

  const metalAmt = num(item.metal_amt ?? item.metal_amount);
  const materials =
    metalAmt +
    sumOf(diaRows, (r) => r.amount) +
    sumOf(stoneRows, (r) => r.amount);

  // ── Making ──
  const makingCharge = num(item.making_charge);
  const makingFixed = num(item.making_amt ?? item.making_amount);
  const kind = makingCharge ? 'percent' : makingFixed ? 'fixed' : 'none';
  const makingAmt = makingCharge
    ? (materials * makingCharge) / 100
    : makingFixed;

  // ── Discounts saved with the item (before GST) ──
  const diaDisc = num(item.diamond_discount_amount);
  const stoneDisc = num(item.stone_discount_amount);
  const makingDisc = num(item.making_discount_amount);

  // ── Applied making discount % ──
  // %-based making: points off the rate (18% → 10% = 8%), saved as
  // making_discount_percent; fixed making: % of the fixed amount.
  let makingDiscPercent = 0;
  if (makingDisc > 0) {
    if (kind === 'percent') {
      makingDiscPercent =
        num(item.making_discount_percent) ||
        (materials > 0 ? (makingDisc / materials) * 100 : 0);
    } else if (makingAmt > 0) {
      makingDiscPercent = (makingDisc / makingAmt) * 100;
    }
  }
  const makingEffective =
    kind === 'percent' ? Math.max(0, makingCharge - makingDiscPercent) : 0;

  // saved % of diamond / stone discounts (only when typed as %)
  const diaPercent =
    item.diamond_discount_mode === 'percent'
      ? num(item.diamond_discount_value)
      : 0;
  const stonePercent =
    item.stone_discount_mode === 'percent' ? num(item.stone_discount_value) : 0;

  // ── GST rate (saved by the details page, else default) ──
  const gstRate = num(item.gst_rate) || DEFAULT_GST_RATE;
  const gstFactor = 1 + gstRate / 100;

  // ── Prices (saved values first, calculated values for older items) ──
  const beforeDiscount =
    num(item.subtotal_before_discount) || materials + makingAmt;
  const listPrice =
    num(item.price_before_discount) || beforeDiscount * gstFactor;
  const amount = num(item.final_price) || num(item.grand_total) || listPrice;

  const taxable = num(item.subtotal) || amount / gstFactor;
  const gst = num(item.gst_amount ?? item.gst) || amount - taxable;

  const savedDisc =
    num(item.discount_amount) || diaDisc + stoneDisc + makingDisc;
  const discount = savedDisc
    ? round2(savedDisc)
    : Math.max(0, round2(beforeDiscount - taxable));

  // ── Texts ──
  const karat = item.material
    ? `${item.material}K`
    : item.quality_code
      ? `${item.quality_code}K`
      : '';
  const netWt = num(item.net_weight ?? item.net_wt);
  const diaWt = sumOf(diaRows, (r) => r.weight);
  const stoneWt = sumOf(stoneRows, (r) => r.weight);
  const summary = [
    `${[karat, item.metal].filter(Boolean).join(' ')}${netWt ? ` ${netWt} g` : ''}`.trim(),
    diaWt ? `diamonds ${diaWt.toFixed(2)} ct` : '',
    stoneWt ? `stones ${stoneWt.toFixed(2)} ct` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return {
    item,
    code: item.jewel_code,
    title:
      `${titleCase(item.product_category)} ${titleCase(item.sub_category || item.subcategory)}`.trim(),
    summary,
    listPrice: round2(listPrice),
    beforeDiscount: round2(beforeDiscount),
    discount,
    discountPercent: round2(
      beforeDiscount > 0 ? (discount / beforeDiscount) * 100 : 0,
    ),
    taxable: round2(taxable),
    gstRate,
    gst: round2(gst),
    amount: round2(amount),
    metal: {
      karat,
      colour: item.metal_colour || item.metal || '',
      purity: item.purity ? num(item.purity) : null,
      netWt,
      grossWt: num(item.gross_weight ?? item.gross_wt),
      rate: num(item.metal_rate),
      amount: metalAmt,
    },
    making: {
      kind,
      percent: makingCharge,
      effectivePercent: round2(makingEffective),
      amount: makingAmt,
      discount: makingDisc,
      discountPercent: round2(makingDiscPercent),
    },
    groups: [
      makeGroup(
        'Diamond',
        diaRows,
        diaDisc,
        item.total_diamond_cost,
        diaPercent,
      ),
      makeGroup(
        'Colour stone',
        stoneRows,
        stoneDisc,
        item.total_stone_cost,
        stonePercent,
      ),
    ].filter((g): g is Group => !!g),
  };
}

// ─────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────
@Component({
  selector: 'app-cart',
  imports: [
    RouterLink,
    ButtonModule,
    CardModule,
    ConfirmDialogModule,
    Dialog,
    ReactiveFormsModule,
    InputTextModule,
    Textarea,
    FloatLabelModule,
    DatePickerModule,
    SelectModule, // <p-select> country code
  ],
  providers: [ConfirmationService],
  templateUrl: './cart.component.html',
  styleUrl: './cart.component.css',
})
export class CartComponent {
  private router = inject(Router);
  private location = inject(Location);
  private confirm = inject(ConfirmationService);
  private messageService = inject(MessageService);
  private _apiService = inject(ApiService);
  private _whatsapp = inject(WhatsappService);
  private _authService = inject(AuthService);

  // ── State ──
  items = signal<any[]>(this.readCart());
  cards = computed(() => this.items().map(buildCard));
  imageFailed = signal<Set<string>>(new Set());
  openSpecs = signal<Set<string>>(new Set());

  // ── Order summary ──
  // The lines are derived so they always add up on screen:
  //   before discount − discount = taxable value
  //   taxable value   + GST      = total

  get userRole(): string {
    return this._authService.getUserRole();
  }

  /** Final payable of all pieces, inc. GST (sum of the piece prices shown) */
  total = computed(() => round2(sumOf(this.cards(), (c) => c.amount)));

  /** Value after discount, excl. GST */
  taxableValue = computed(() => round2(sumOf(this.cards(), (c) => c.taxable)));

  /** Cart value before any discount, excl. GST */
  cartValueBeforeDiscount = computed(() =>
    round2(sumOf(this.cards(), (c) => c.beforeDiscount)),
  );

  /** Total discount of all pieces (before GST) */
  discountTotal = computed(() =>
    round2(Math.max(0, this.cartValueBeforeDiscount() - this.taxableValue())),
  );

  /** Cart discount as % of the value before discount */
  discountPercent = computed(() => {
    const before = this.cartValueBeforeDiscount();
    return before > 0 ? round2((this.discountTotal() / before) * 100) : 0;
  });

  /** GST of all pieces */
  gstTotal = computed(() => round2(this.total() - this.taxableValue()));

  /** One rate when every piece uses the same rate, else null (mixed) */
  gstRate = computed<number | null>(() => {
    const rates = new Set(this.cards().map((c) => c.gstRate));
    return rates.size === 1 ? [...rates][0] : null;
  });

  // ── Local storage (read from and written back to the same key) ──
  private readCart(): any[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_KEY) ?? '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private customerCart = inject(CustomerCartService);

  private writeCart(list: any[]): void {
    this.customerCart.sync(list);
    this.items.set(list);
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(list));
    } catch {
      /* storage blocked – cart still works for this session */
    }
  }

  // ── Actions ──
  goBack(fallback = '/products/product-search'): void {
    window.history.length > 1
      ? this.location.back()
      : this.router.navigateByUrl(fallback);
  }

  removeItem(code: string): void {
    this.confirm.confirm({
      header: 'Remove item',
      message: 'Remove this item from the cart?',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Remove',
      rejectLabel: 'Cancel',
      rejectButtonProps: {
        label: 'Cancel',
        severity: 'contrast',
      },
      acceptButtonProps: {
        label: 'Delete',
        severity: 'danger',
        outlined: true,
      },

      accept: () => {
        this.writeCart(
          this.items().filter(
            (i) => normCode(i?.jewel_code) !== normCode(code),
          ),
        );
      },
    });
  }

  loading = signal(false);

  /** The cart that was sent; any change makes the button active again */
  private sentCart = signal<any[] | null>(null);
  selectionSent = computed(() => this.sentCart() === this.items());

  /** Customer: sends the selection to the store (admin gets a WhatsApp message) */
  markSelection(): void {
    const items = this.items();
    if (!items.length || this.loading()) return;

    this.loading.set(true);
    this.customerCart.send(items).subscribe({
      next: () => {
        this.loading.set(false);
        this.sentCart.set(items);
        this.messageService.add({
          severity: 'success',
          summary: 'Selection sent',
          detail: 'Our team will contact you soon.',
        });
      },
      error: (err) => {
        this.loading.set(false);
        this.messageService.add({
          severity: 'error',
          summary: 'Not sent',
          detail:
            err?.error?.message ||
            'Could not send your selection. Please try again.',
        });
      },
    });
  }

  /**
   * Builds the invoice draft and saves it.
   * Returns true when the API confirmed the save (so the form can close).
   * The draft (incl. the customer, if any) is built synchronously before the
   * first await, so clearing `customer` afterwards is safe.
   */
  async saveForLater(): Promise<boolean> {
    // Generate the latest invoice draft from the current cart
    this.sendToInvoice();

    const draftData = localStorage.getItem(INVOICE_DRAFT_KEY);

    if (!draftData) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Warning',
        detail: 'Unable to find the invoice draft.',
      });
      return false;
    }

    let draft: any;

    try {
      draft = JSON.parse(draftData);
    } catch (error) {
      console.error('Invalid invoice draft:', error);

      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail: 'Invalid invoice draft data.',
      });
      return false;
    }

    if (
      !draft.items ||
      !Array.isArray(draft.items) ||
      draft.items.length === 0
    ) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Empty Draft',
        detail: 'No invoice products available to save.',
      });
      return false;
    }

    console.log('Invoice draft being sent to Google Sheets:', draft);

    // enable loading state
    this.loading.set(true);

    // Send the COMPLETE invoice draft object, not savedItems
    try {
      const res: any = await firstValueFrom(
        this._apiService.saveForLater(draft),
      );

      if (res?.success) {
        this.messageService.add({
          severity: 'success',
          summary: 'Success',
          detail: 'Saved for later successfully!',
        });

        // Remove the draft only after successful saving
        // localStorage.removeItem(INVOICE_DRAFT_KEY);
        return true;
      }
      return false;
    } catch (err: any) {
      console.error('Save invoice draft API error:', err);
      console.error('Backend response:', err?.error);

      this.messageService.add({
        severity: 'error',
        summary: 'Error',
        detail:
          err?.error?.message ||
          err?.error?.error ||
          'Failed to save invoice draft.',
      });
      return false;
    } finally {
      this.loading.set(false);
    }
  }

  toggleSpec(code: string): void {
    this.openSpecs.update((s) => {
      const next = new Set(s);
      next.has(code) ? next.delete(code) : next.add(code);
      return next;
    });
  }

  isSpecOpen(code: string): boolean {
    return this.openSpecs().has(code);
  }

  // ── Customer form (opens on "Send to invoice") ──
  invoiceFormOpen = signal(false);
  customer = signal<CustomerDetails | null>(null);
  readonly today = new Date(); // max date for DOB / anniversary

  /** Country list for the code dropdown */
  readonly countries: Country[] = COUNTRIES;

  customerForm = new FormGroup({
    country: new FormControl<string>(DEFAULT_COUNTRY_ISO, {
      nonNullable: true,
      validators: [Validators.required],
    }),
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(100)],
    }),
    contact_number: new FormControl('', {
      nonNullable: true,
      validators: phoneValidators(DEFAULT_COUNTRY_ISO),
    }),
    address: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(500)],
    }),
    dob: new FormControl<Date | null>(null),
    anniversary: new FormControl<Date | null>(null),
    pan: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(PAN_REGEX)], // empty is allowed
    }),
    // WhatsApp only: employee confirms the customer agreed to receive messages
    whatsapp_optin: new FormControl(false, { nonNullable: true }),
  });

  // ── Customer lookup by mobile number ──
  /** idle | searching | found (details filled in) | new (no saved customer) */
  customerLookup = signal<'idle' | 'searching' | 'found' | 'new'>('idle');
  /** Values the lookup filled in last time (so a later lookup may replace them) */
  private autoFilled: Partial<Record<AutoField, any>> = {};

  constructor() {
    // A valid mobile number -> look the customer up and fill the empty fields
    this.customerForm.controls.contact_number.valueChanges
      .pipe(
        debounceTime(400),
        distinctUntilChanged(),
        tap(() => this.customerLookup.set('idle')),
        filter(() => this.customerForm.controls.contact_number.valid),
        tap(() => this.customerLookup.set('searching')),
        switchMap(
          (mobile) =>
            this._apiService
              .getSavedCustomerByMobile(mobile)
              .pipe(catchError(() => of(null))), // lookup failure never blocks the form
        ),
        takeUntilDestroyed(),
      )
      .subscribe((res) => this.applyCustomer(res?.customer ?? null));
  }

  /**
   * Fills the form from a saved customer.
   * Only empty fields, or fields still holding the previous lookup's value, are
   * changed: anything the salesperson typed is kept. When the number belongs to
   * nobody, the previous lookup's values are cleared (no wrong customer data).
   */
  private applyCustomer(c: any | null): void {
    const found: Partial<Record<AutoField, any>> = c
      ? {
          name: c.name || '',
          address: c.address || '',
          pan: c.pan || '',
          dob: fromIsoDate(c.dob),
          anniversary: fromIsoDate(c.anniversary),
        }
      : {};

    const same = (a: any, b: any) =>
      a instanceof Date && b instanceof Date
        ? a.getTime() === b.getTime()
        : a === b;

    for (const k of AUTO_FIELDS) {
      const ctrl = this.customerForm.get(k)!;
      const current = ctrl.value;
      const empty = current === '' || current === null;
      const fromLastLookup =
        k in this.autoFilled && same(current, this.autoFilled[k]);
      if (!empty && !fromLastLookup) continue; // typed by the salesperson: keep
      const isDate = k === 'dob' || k === 'anniversary';
      ctrl.setValue(found[k] ?? (isDate ? null : ''));
    }

    this.autoFilled = found;
    this.customerLookup.set(c ? 'found' : 'new');
  }

  /** Back to an empty form with the default country (after a successful submit) */
  private resetCustomerForm(): void {
    this.customerForm.reset({ country: DEFAULT_COUNTRY_ISO });
    this.onCountryChange();
    this.autoFilled = {};
    this.customerLookup.set('idle');
  }

  /** Currently selected country (falls back to the default / first one) */
  get selectedCountry(): Country {
    const iso = this.customerForm.controls.country.value;
    return (
      this.countries.find((c) => c.iso === iso) ??
      this.countries.find((c) => c.iso === DEFAULT_COUNTRY_ISO) ??
      this.countries[0]
    );
  }

  get isIndia(): boolean {
    return this.selectedCountry?.iso === INDIA_ISO;
  }

  /** India: exactly 10 digits; other countries: up to 15 digits */
  get phoneMaxLength(): number {
    return this.isIndia ? 10 : 15;
  }

  /** Country changed: swap the phone rule and re-check the number */
  onCountryChange(): void {
    const phone = this.customerForm.controls.contact_number;
    phone.setValidators(phoneValidators(this.selectedCountry.iso));
    // keep digits only and cut to the new maximum length
    phone.setValue(
      phone.value.replace(/\D/g, '').slice(0, this.phoneMaxLength),
    );
    phone.updateValueAndValidity();
  }

  async submitCustomerForm(): Promise<void> {
    if (this.customerForm.invalid) {
      this.customerForm.markAllAsTouched();
      return;
    }
    const v = this.customerForm.getRawValue();

    // "Share on WhatsApp" uses the same form but sends the PDF instead of saving the draft
    if (this.formMode() === 'whatsapp') {
      const sent = await this.shareOnWhatsApp(v);
      if (sent) {
        this.invoiceFormOpen.set(false);
        this.resetCustomerForm();
      }
      return;
    }

    this.customer.set({
      name: v.name.trim(),
      country_code: this.selectedCountry.dial,
      contact_number: v.contact_number.trim(),
      address: v.address.trim(),
      dob: toIsoDate(v.dob),
      anniversary: toIsoDate(v.anniversary),
      pan: v.pan.trim().toUpperCase(),
    });

    try {
      const saved = await this.saveForLater(); // reads this.customer() before its first await
      if (saved) {
        this.invoiceFormOpen.set(false);
        // back to the default country and its phone rule
        this.resetCustomerForm();
      }
    } finally {
      this.customer.set(null); // keeps plain "Save for later" free of customer data
    }
  }

  /** Same dialog, two purposes */
  formMode = signal<'save' | 'whatsapp'>('save');

  openInvoiceForm(): void {
    if (!this.items().length) return;
    this.formMode.set('save');
    this.invoiceFormOpen.set(true);
  }

  openWhatsappForm(): void {
    if (!this.items().length) return;
    this.formMode.set('whatsapp');
    this.invoiceFormOpen.set(true);
  }

  // ── WhatsApp sharing ──
  /** Builds the existing cart PDF, converts it to a Blob and sends it through the backend. */
  private async shareOnWhatsApp(v: {
    name: string;
    contact_number: string;
    whatsapp_optin: boolean;
  }): Promise<boolean> {
    // country dial code (digits only) + national number, e.g. "91" + "9876543210"
    const to =
      this.selectedCountry.dial.replace(/\D/g, '') + v.contact_number.trim();
    const name = v.name.trim();

    this.loading.set(true);
    try {
      const doc = await this.buildCartPdf(); // same jsPDF drawing code as "Create PDF"
      const pdf = doc.output('blob');

      const res = await firstValueFrom(
        this._whatsapp.sendPdf({
          pdf,
          to,
          fileName: `cart-${this.dateStamp()}.pdf`,
          optIn: true,
          customerName: name,
          documentRef: this.cards()
            .map((c) => c.code)
            .join(', '),
          caption: `Hello ${name}, please find your selected jewellery details attached.`,
        }),
      );

      // "accepted" is not "delivered": the status is updated later by the webhook
      this.messageService.add({
        severity: 'success',
        summary: 'Sent to WhatsApp',
        detail: res.message,
      });
      return true;
    } catch (err: any) {
      console.error('WhatsApp share error:', err);
      this.messageService.add({
        severity: 'error',
        summary: 'WhatsApp failed',
        detail: err?.error?.message || 'Could not send the PDF on WhatsApp.',
      });
      return false;
    } finally {
      this.loading.set(false);
    }
  }

  private dateStamp(): string {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  // PDF GENERATION FOR SELECTIONS
  // ── Create PDF ──
  pdfLoading = signal(false);

  /** Draws the cart PDF and returns the jsPDF instance (drawing code unchanged). */
  private async buildCartPdf(): Promise<jsPDF> {
    {
      const doc = new jsPDF({ unit: 'mm', format: 'a4' });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const M = 14; // page margin
      const cardW = pageW - M * 2;
      const rs = (n: number) => `Rs. ${this.inr(n)}`;
      const GREEN: [number, number, number] = [4, 120, 87];
      const GREY: [number, number, number] = [107, 114, 128];
      const DARK: [number, number, number] = [17, 24, 39];

      // ── Header: brand logo + title + date ──
      const logoTop = 10;
      let titleX = M;
      let titleY = 16;
      let headerBottom = 20;

      const logo = await this.loadLogo();
      if (logo) {
        try {
          // keep the logo's own proportions inside the max box
          const { width, height } = doc.getImageProperties(logo);
          const ratio = width / height || 1;
          let logoH = PDF_LOGO_MAX_H;
          let logoW = logoH * ratio;
          if (logoW > PDF_LOGO_MAX_W) {
            logoW = PDF_LOGO_MAX_W;
            logoH = logoW / ratio;
          }
          const fmt = /^data:image\/png/i.test(logo) ? 'PNG' : 'JPEG';
          doc.addImage(logo, fmt, M, logoTop, logoW, logoH);

          titleX = M + logoW + 5;
          titleY = logoTop + logoH / 2 + 2; // title centred on the logo
          headerBottom = logoTop + logoH + 2;
        } catch {
          /* unsupported image – header without logo */
        }
      }

      doc
        .setFont('helvetica', 'bold')
        .setFontSize(16)
        .setTextColor(...DARK);
      doc.text('Cart', titleX, titleY);
      doc
        .setFont('helvetica', 'normal')
        .setFontSize(9)
        .setTextColor(...GREY);
      const n = this.cards().length;
      doc.text(`${n} ${n === 1 ? 'piece' : 'pieces'}`, titleX + 14, titleY);
      doc.text(new Date().toLocaleDateString('en-IN'), pageW - M, titleY, {
        align: 'right',
      });

      // thin line under the header
      doc.setDrawColor(229, 231, 235).setLineWidth(0.3);
      doc.line(M, headerBottom + 1, pageW - M, headerBottom + 1);

      let y = headerBottom + 5;

      // ── One card per piece ──
      for (const c of this.cards()) {
        // Right-hand lines
        const right: {
          text: string;
          size: number;
          color: [number, number, number];
          bold?: boolean;
        }[] = [];

        const diamond = c.groups.find((g) => g.title === 'Diamond');
        const stone = c.groups.find((g) => g.title === 'Colour stone');

        right.push({
          text: `Metal amount: ${rs(c.metal.amount)}`,
          size: 8,
          color: GREY,
        });
        if (diamond) {
          right.push({
            text: `Total diamond amount: ${rs(diamond.net)}`,
            size: 8,
            color: GREY,
          });
        }
        if (stone) {
          right.push({
            text: `Total stone amount: ${rs(stone.net)}`,
            size: 8,
            color: GREY,
          });
        }
        right.push({ text: rs(c.amount), size: 11, color: DARK, bold: true });
        right.push({
          text: `Inc. GST ${c.gstRate}% · ${rs(c.gst)}`,
          size: 7,
          color: GREY,
        });

        const cardH = Math.max(32, 8 + right.length * 4.8);

        // New page if the card does not fit
        if (y + cardH > pageH - M) {
          doc.addPage();
          y = M;
        }

        // Card box
        doc.setDrawColor(229, 231, 235).setFillColor(255, 255, 255);
        doc.roundedRect(M, y, cardW, cardH, 2, 2, 'FD');

        // Image
        const imgSize = 24;
        const imgX = M + 4;
        const imgY = y + 4;
        doc.setFillColor(255, 247, 237);
        doc.roundedRect(imgX, imgY, imgSize, imgSize, 1.5, 1.5, 'F');
        const img = await this.toDataUrl(
          this.imageUrl(c.code, c.item.product_image_url),
        );
        if (img) {
          try {
            const fmt = /^data:image\/png/i.test(img) ? 'PNG' : 'JPEG';
            doc.addImage(img, fmt, imgX, imgY, imgSize, imgSize);
          } catch {
            /* unsupported image – keep the empty box */
          }
        } else {
          doc.setFontSize(7).setTextColor(156, 163, 175);
          doc.text('No image', imgX + imgSize / 2, imgY + imgSize / 2, {
            align: 'center',
          });
        }

        // Left text: code, title, summary
        const textX = imgX + imgSize + 4;
        doc
          .setFont('courier', 'normal')
          .setFontSize(7)
          .setTextColor(...GREY);
        doc.text(String(c.code ?? ''), textX, y + 8);
        doc
          .setFont('helvetica', 'bold')
          .setFontSize(10)
          .setTextColor(...DARK);
        doc.text(doc.splitTextToSize(c.title, 70).slice(0, 1), textX, y + 13);
        doc
          .setFont('helvetica', 'normal')
          .setFontSize(8)
          .setTextColor(...GREY);
        doc.text(
          doc.splitTextToSize(c.summary || '', 70).slice(0, 3),
          textX,
          y + 18,
        );

        // Right text (right aligned)
        const rx = M + cardW - 4;
        let ry = y + 8;
        for (const r of right) {
          doc
            .setFont('helvetica', r.bold ? 'bold' : 'normal')
            .setFontSize(r.size)
            .setTextColor(...r.color);
          doc.text(r.text, rx, ry, { align: 'right' });
          ry += r.size >= 10 ? 5.5 : 4.4;
        }

        y += cardH + 4;
      }

      // ── Order summary ──
      const rate = this.gstRate();
      const discPct = this.discountPercent();
      const body: any[] = [
        [
          `Cart value before discount (${n} ${n === 1 ? 'piece' : 'pieces'})`,
          rs(this.cartValueBeforeDiscount()),
        ],
        [
          `Discount${discPct > 0 ? ` (${discPct}%)` : ''}`,
          `- ${rs(this.discountTotal())}`,
        ],
        ['Taxable value', rs(this.taxableValue())],
        [`GST${rate !== null ? ` (${rate}%)` : ''}`, rs(this.gstTotal())],
        ['Total (Inc. GST)', rs(this.total())],
      ];

      if (y + 50 > pageH - M) {
        doc.addPage();
        y = M;
      }

      autoTable(doc, {
        startY: y + 2,
        head: [['Order summary', '']],
        body,
        theme: 'plain',
        margin: { left: M, right: M },
        styles: { fontSize: 9, cellPadding: 2.5, textColor: DARK },
        headStyles: { fontStyle: 'bold', fontSize: 11 },
        columnStyles: { 1: { halign: 'right' } },
        didParseCell: (d) => {
          if (d.section !== 'body') return;
          if (d.row.index === 1) d.cell.styles.textColor = GREEN;
          if (d.row.index === body.length - 1) {
            d.cell.styles.fontStyle = 'bold';
            d.cell.styles.fontSize = 11;
            d.cell.styles.fillColor = [229, 231, 235];
          }
        },
      });

      return doc;
    }
  }

  /** Download button: same behaviour as before. */
  async createPdf(): Promise<void> {
    if (!this.cards().length || this.pdfLoading()) return;
    this.pdfLoading.set(true);

    try {
      const doc = await this.buildCartPdf();
      doc.save(`cart-${this.dateStamp()}.pdf`);
    } catch (err) {
      console.error('Cart PDF error:', err);
      this.messageService.add({
        severity: 'error',
        summary: 'Failed',
        detail: 'Could not create the PDF',
      });
    } finally {
      this.pdfLoading.set(false);
    }
  }
  /** Brand logo as a data URL (loaded once, then reused) */
  private logoDataUrl: string | null = null;

  private async loadLogo(): Promise<string | null> {
    if (this.logoDataUrl) return this.logoDataUrl;
    // resolve against <base href> so it also works when the app is in a sub-folder
    const url = new URL(PDF_LOGO_PATH, document.baseURI).href;
    this.logoDataUrl = await this.toDataUrl(url);
    return this.logoDataUrl;
  }

  /** Loads an image as a data URL; returns null on CORS/404 errors. */
  private async toDataUrl(url: string): Promise<string | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  // END CODE FOR PDF GENERATION

  sendToInvoice(): void {
    if (!this.items().length) return;

    const draft = {
      createdAt: new Date().toISOString(),
      items: this.cards().map((c) => ({
        jewel_code: c.item.jewel_code,
        product_category: c.item.product_category,
        sub_category: c.item.sub_category || c.item.subcategory || '',
        net_wt: c.item.net_wt ?? c.item.net_weight ?? null,
        gross_weight: c.item.gross_weight ?? null,
        purity: c.metal.karat || null,
        hsn_no: c.item.hsn_no ?? null,
        list_price: c.listPrice, // before discount, inc. GST
        value_before_discount: c.beforeDiscount, // before discount, excl. GST
        piece_discount: c.discount, // before GST
        piece_discount_percent: c.discountPercent,
        making_percent: c.making.percent, // e.g. 18
        making_discount_percent: c.making.discountPercent, // e.g. 8
        making_effective_percent: c.making.effectivePercent, // e.g. 10
        diamond_discount_percent:
          c.groups.find((g) => g.title === 'Diamond')?.discountPercent ?? 0,
        stone_discount_percent:
          c.groups.find((g) => g.title === 'Colour stone')?.discountPercent ??
          0,
        taxable_value: c.taxable, // after discount, excl. GST
        gst_rate: c.gstRate,
        gst_amount: c.gst,
        total_diamond_cost: num(c.item.total_diamond_cost),
        total_stone_cost: num(c.item.total_stone_cost),
        price: c.amount, // payable, inc. GST
      })),
      cart_value_before_discount: this.cartValueBeforeDiscount(),
      discount_amount: this.discountTotal(),
      discount_percent: this.discountPercent(),
      taxable_value: this.taxableValue(),
      gst_rate: this.gstRate(),
      gst_amount: this.gstTotal(),
      customer: this.customer(), // null unless the form was filled
      total: this.total(),
    };

    try {
      localStorage.setItem(INVOICE_DRAFT_KEY, JSON.stringify(draft));
    } catch {
      this.messageService.add({
        severity: 'error',
        summary: 'Failed',
        detail: 'Could not prepare the invoice',
      });
      return;
    }
    // this.router.navigateByUrl('/invoice');
  }

  // ── Template helpers ──
  inr(n: number): string {
    return (n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  wt(n: number, digits = 3): string {
    return (n || 0).toFixed(digits);
  }

  imageUrl(code: string, url?: string): string {
    return (
      url || `${environment.SYNC_IMAGE_URL}/${encodeURIComponent(code)}.jpg`
    );
  }

  onImgError(code: string): void {
    this.imageFailed.update((s) => new Set(s).add(code));
  }

  //clear cart at once
  clearCart(): void {
    this.confirm.confirm({
      header: 'Clear cart',
      message: 'Remove all pieces from the cart?',
      icon: 'pi pi-exclamation-triangle',
      acceptLabel: 'Clear',

      rejectLabel: 'Cancel',
      rejectButtonProps: {
        label: 'Cancel',
        severity: 'contrast',
      },
      acceptButtonProps: {
        label: 'Remove',
        severity: 'danger',
        outlined: true,
      },

      accept: () => {
        this.writeCart([]);
        this.openSpecs.set(new Set());
        // this.writeCart();
      },
    });
  }
}
