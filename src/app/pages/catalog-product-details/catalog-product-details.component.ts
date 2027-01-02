import { Component, computed, inject, signal } from '@angular/core';
import { TitleCasePipe } from '@angular/common';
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
    TitleCasePipe,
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
  metalOpen = signal(false);
  diamondsOpen = signal(false);
  stonesOpen = signal(false);

  /** Centerpiece rows, shown in bold: one for the diamonds, one for the stones */
  readonly centerpieces = computed(() => {
    const p = this.item();
    return new Set<any>([
      ...this.findCenterpiece(p?.diamonds, 'diamond_pieces', 'diamond_amount'),
      ...this.findCenterpiece(p?.stones, 'stone_pieces', 'stone_sale_amount'),
    ]);
  });

  /** "Diamond Necklace - Wreth" */
  readonly title = computed(() => {
    const p = this.item();
    if (!p) return '';
    const name = this.cat.name(p);
    const sub = titleCase(p.sub_category);
    return sub && sub !== name ? `${name} - ${sub}` : name;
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

  /**
   * Centerpiece = the row with a single piece and the highest price.
   * Only when there is more than one row. Equal prices (a pair) are all marked,
   * but not when every row is the same.
   */
  private findCenterpiece(
    rows: any[] | undefined,
    piecesKey: string,
    priceKey: string,
  ): any[] {
    if (!rows || rows.length < 2) return [];
    const single = rows.filter((r) => +r[piecesKey] === 1 && +r[priceKey] > 0);
    const highest = Math.max(...single.map((r) => +r[priceKey]));
    const found = single.filter((r) => +r[priceKey] === highest);
    return found.length < rows.length ? found : [];
  }

  private reset(code: string) {
    this.code.set(code);
    this.item.set(null);
    this.state.set('loading');
    this.imageFailed.set(false);
    this.videos.set([]);
    this.mediaIndex.set(0);
    this.metalOpen.set(false);
    this.diamondsOpen.set(false);
    this.stonesOpen.set(false);
    window.scrollTo({ top: 0 });
  }

  tryAgain() {
    window.location.reload();
  }

  /** 14917200 -> "1,49,17,200.00" */
  money(n: number): string {
    return (n || 0).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  carat(n: number): string {
    return `${+(n || 0).toFixed(3)}`;
  }

  /** "11-14 | RD"; empty parts are left out */
  join(...parts: string[]): string {
    return parts.filter(Boolean).join(' | ');
  }
}
