import { Component, computed, inject, signal } from '@angular/core';
import { Location } from '@angular/common';
import { Router, RouterLink } from '@angular/router';

import { ButtonModule } from 'primeng/button';
import { CardModule } from 'primeng/card';
import { ConfirmDialogModule } from 'primeng/confirmdialog';
import { ConfirmationService, MessageService } from 'primeng/api';

import { environment } from '../../../../environments/environment';
import { ApiService } from '../../../services/api.service';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Dialog } from 'primeng/dialog';

import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { Textarea } from 'primeng/textarea';
import { FloatLabelModule } from 'primeng/floatlabel';

// ─────────────────────────────────────────────
// Constants & helpers
// ─────────────────────────────────────────────
const CART_KEY = 'savedItems'; // same key the product-details page saves to
const INVOICE_DRAFT_KEY = 'invoiceDraft';
const DEFAULT_GST_RATE = 3; // %, used only when an item has no saved gst_rate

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

  // ── State ──
  items = signal<any[]>(this.readCart());
  cards = computed(() => this.items().map(buildCard));
  imageFailed = signal<Set<string>>(new Set());
  openSpecs = signal<Set<string>>(new Set());

  // ── Order summary ──
  // The lines are derived so they always add up on screen:
  //   before discount − discount = taxable value
  //   taxable value   + GST      = total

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

  private writeCart(list: any[]): void {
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

  // clearCart(): void {
  //   this.confirm.confirm({
  //     header: 'Clear cart',
  //     message: 'Remove all pieces from the cart?',
  //     icon: 'pi pi-exclamation-triangle',
  //     acceptLabel: 'Clear',
  //     rejectLabel: 'Cancel',
  //     accept: () => {
  //       this.writeCart([]);
  //       this.openSpecs.set(new Set());
  //     },
  //   });
  // }

  //save for later action

  loading = signal(false);

  saveForLater(): void {
    // Generate the latest invoice draft from the current cart
    this.sendToInvoice();
    //enble loading state
    this.loading.set(true);

    const draftData = localStorage.getItem(INVOICE_DRAFT_KEY);

    if (!draftData) {
      this.messageService.add({
        severity: 'warn',
        summary: 'Warning',
        detail: 'Unable to find the invoice draft.',
      });
      return;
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
      return;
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
      return;
    }

    console.log('Invoice draft being sent to Google Sheets:', draft);

    // Send the COMPLETE invoice draft object, not savedItems
    this._apiService.saveForLater(draft).subscribe({
      next: (res: any) => {
        if (res.success) {
          this.messageService.add({
            severity: 'success',
            summary: 'Success',
            detail: 'Saved for later successfully!',
          });

          // Remove the draft only after successful saving
          // localStorage.removeItem(INVOICE_DRAFT_KEY);
        }

        this.loading.set(false);
      },

      error: (err: any) => {
        console.error('Save invoice draft API error:', err);
        console.error('Backend response:', err.error);

        this.messageService.add({
          severity: 'error',
          summary: 'Error',
          detail:
            err.error?.message ||
            err.error?.error ||
            'Failed to save invoice draft.',
        });
      },
    });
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
  customer = signal<{
    name: string;
    contact_number: string;
    address: string;
  } | null>(null);

  customerForm = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2)],
    }),
    contact_number: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^\d{10}$/)],
    }),
    address: new FormControl('', { nonNullable: true }), // optional
  });

  openInvoiceForm(): void {
    if (!this.items().length) return;
    this.invoiceFormOpen.set(true);
  }

  submitCustomerForm(): void {
    if (this.customerForm.invalid) {
      this.customerForm.markAllAsTouched();
      return;
    }
    const v = this.customerForm.getRawValue();
    this.customer.set({
      name: v.name.trim(),
      contact_number: v.contact_number.trim(),
      address: v.address.trim(),
    });

    // Existing process: builds the draft, then makes the API call
    this.saveForLater();

    // The draft is already built, so clear it to keep "Save for later" unaffected
    this.customer.set(null);
    this.invoiceFormOpen.set(false);
    this.customerForm.reset();
  }

  // PDF GENERATION FOR SELECTIONS
  // ── Create PDF ──
  pdfLoading = signal(false);

  async createPdf(): Promise<void> {
    if (!this.cards().length || this.pdfLoading()) return;
    this.pdfLoading.set(true);

    try {
      const doc = new jsPDF({ unit: 'mm', format: 'a4' });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const M = 14; // page margin
      const cardW = pageW - M * 2;
      const rs = (n: number) => `Rs. ${this.inr(n)}`;
      const GREEN: [number, number, number] = [4, 120, 87];
      const GREY: [number, number, number] = [107, 114, 128];
      const DARK: [number, number, number] = [17, 24, 39];

      // ── Header ──
      doc
        .setFont('helvetica', 'bold')
        .setFontSize(16)
        .setTextColor(...DARK);
      doc.text('Cart', M, 16);
      doc
        .setFont('helvetica', 'normal')
        .setFontSize(9)
        .setTextColor(...GREY);
      const n = this.cards().length;
      doc.text(`${n} ${n === 1 ? 'piece' : 'pieces'}`, M + 14, 16);
      doc.text(new Date().toLocaleDateString('en-IN'), pageW - M, 16, {
        align: 'right',
      });

      let y = 24;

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

      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      doc.save(`cart-${stamp}.pdf`);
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
}
