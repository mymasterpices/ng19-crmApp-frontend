import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { environment } from '../../environments/environment';

export interface MediaItem {
  type: 'image' | 'video';
  url: string;
  title: string;
}

@Injectable({ providedIn: 'root' })
export class ProductMediaService {
  private http = inject(HttpClient);
  // trailing slash removed so URLs never become "//api/..."
  private apiUrl = environment.API_URL.replace(/\/+$/, '');

  /** GET /api/products/:tagNumber/videos → Nextcloud videos with playable stream URLs */
  getVideos(tagNumber: string): Observable<MediaItem[]> {
    return this.http
      .get<{
        videos: MediaItem[];
      }>(`${this.apiUrl}/api/products/${encodeURIComponent(tagNumber)}/videos`)
      .pipe(
        map((res) =>
          res.videos.map((v) => ({ ...v, url: this.apiUrl + v.url })),
        ),
      );
  }
}
