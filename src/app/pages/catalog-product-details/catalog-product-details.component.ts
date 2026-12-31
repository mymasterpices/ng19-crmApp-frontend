import { Component, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { catchError, map, of, switchMap, tap } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { ImageModule } from 'primeng/image';

import { ApiService } from '../../services/api.service';
import {
  CatalogueService,
  titleCase,
} from '../../services/catalogue/catalogue.service';
import {
  MediaItem,
  ProductMediaService,
} from '../../services/product-media.service';
import { CatalogueHeaderComponent } from '../catalogue-header/catalogue-header.component';

/** One product for the customer: photo, videos, details and full price */
@Component({
  selector: 'app-catalog-product-details',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    ButtonModule,
    ImageModule,
    CatalogueHeaderComponent,
  ],
  templateUrl: './catalog-product-details.component.html',
})
export class CatalogProductDetailsComponent {
  readonly cat = inject(CatalogueService);
  private api = inject(ApiService);
  private mediaApi = inject(ProductMediaService);

  code = signal('');
  item = signal<any | null>(null);
  state = signal<'loading' | 'ready' | 'notFound' | 'failed'>('loading');

  // ---------- Photo and videos ----------
  imageFailed = signal(false);
  private videos = signal<MediaItem[]>([]);
  mediaIndex = signal(0);
  readonly media = computed<MediaItem[]>(() => {
    const p = this.item();
    if (!p) return [];
    const image: MediaItem = {
      type: 'image',
      url: this.cat.imageUrl(p),
      title: 'Photo',
    };
    return [...(this.imageFailed() ? [] : [image]), ...this.videos()];
  });
  readonly shown = computed(
    () => this.media()[this.mediaIndex()] ?? this.media()[0] ?? null,
  );

  // ---------- Price ----------
  readonly price = computed(() => this.cat.breakup(this.item() ?? {}));
  diamondsOpen = signal(false);
  stonesOpen = signal(false);

  readonly facts = computed(() => {
    const p = this.item();
    if (!p) return [];
    return [
      { label: 'Type', value: titleCase(p.sub_category) },
      { label: 'Purity', value: this.cat.karat(p) },
      { label: 'Metal colour', value: titleCase(p.metal) },
      { label: 'Net weight', value: p.net_wt ? `${p.net_wt} g` : '' },
      { label: 'Gross weight', value: p.gross_wt ? `${p.gross_wt} g` : '' },
      { label: 'Collection', value: titleCase(p.collection) },
      { label: 'For', value: titleCase(p.gender) },
      { label: 'Certificate no.', value: p.certificate_no },
    ].filter((f) => f.value);
  });

  constructor() {
    this.cat.start();

    // The address changes when the customer searches another tag here
    inject(ActivatedRoute)
      .paramMap.pipe(
        map((params) => params.get('jewel_code') ?? ''),
        tap((code) => this.reset(code)),
        switchMap((code) =>
          this.api.getGatiProduct(code).pipe(
            map((res) => ({ item: res?.data?.[0] ?? null, failed: false })),
            catchError(() => of({ item: null, failed: true })),
          ),
        ),
        tap(({ item, failed }) => {
          this.item.set(item);
          this.state.set(failed ? 'failed' : item ? 'ready' : 'notFound');
        }),
        switchMap(({ item }) =>
          item
            ? this.mediaApi
                .getVideos(item.jewel_code)
                .pipe(catchError(() => of([]))) // no videos: only the photo
            : of([]),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((videos) => this.videos.set(videos));
  }

  private reset(code: string) {
    this.code.set(code);
    this.item.set(null);
    this.state.set('loading');
    this.imageFailed.set(false);
    this.videos.set([]);
    this.mediaIndex.set(0);
    this.diamondsOpen.set(false);
    this.stonesOpen.set(false);
    window.scrollTo({ top: 0 });
  }

  tryAgain() {
    window.location.reload();
  }

  carat(n: number): string {
    return `${+(n || 0).toFixed(3)} ct`;
  }

  /** "2.31 ct · 41 pcs" */
  weightAndPieces(weight: number, pieces: number): string {
    return [weight ? this.carat(weight) : '', pieces ? `${pieces} pcs` : '']
      .filter(Boolean)
      .join(' · ');
  }

  /** "RD · 11-14 · G-H · VS" */
  diamondText(d: any): string {
    return [d.shape, d.size, d.colour, d.clarity].filter(Boolean).join(' · ');
  }

  /** Per-gram or per-carat rate; empty when it is not known */
  rate(value: number, unit: string): string {
    return value ? `${this.cat.rupees(value)} / ${unit}` : '';
  }
}
