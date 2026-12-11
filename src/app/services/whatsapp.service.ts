// src/app/services/whatsapp.service.ts
import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

// ⚠ Use the same base-URL property your ApiService uses (I could not see it).
import { environment } from '../../environments/environment';

export interface SendPdfParams {
  pdf: Blob; // from jsPDF: doc.output('blob')
  to: string; // digits with country code, e.g. "919876543210"
  fileName: string;
  optIn: boolean; // customer agreed to receive WhatsApp messages
  caption?: string;
  customerName?: string;
  customerId?: string;
  documentRef?: string; // invoice id / cart piece codes
}

export interface WhatsAppSendResponse {
  success: boolean;
  message: string;
  data?: {
    id: string;
    messageId: string | null;
    mediaId: string;
    mode: 'document' | 'template';
    /** "accepted" = WhatsApp took it. Delivered / read arrive later through the webhook. */
    status: 'accepted';
  };
  code?: number | string;
}

@Injectable({ providedIn: 'root' })
export class WhatsappService {
  private http = inject(HttpClient);
  private readonly base = `${environment.API_URL}/api/whatsapp`; // ⚠ adjust to your environment key

  /** Sends the PDF Blob + number to Express as multipart/form-data. */
  sendPdf(p: SendPdfParams): Observable<WhatsAppSendResponse> {
    const form = new FormData();
    form.append('file', p.pdf, p.fileName);
    form.append('to', p.to);
    form.append('filename', p.fileName);
    form.append('optIn', String(p.optIn));
    if (p.caption) form.append('caption', p.caption);
    if (p.customerName) form.append('customerName', p.customerName);
    if (p.customerId) form.append('customerId', p.customerId);
    if (p.documentRef) form.append('documentRef', p.documentRef);

    // No Content-Type header: the browser adds the multipart boundary.
    // Your existing auth interceptor adds the token as it does for other calls.
    return this.http.post<WhatsAppSendResponse>(`${this.base}/send-pdf`, form);
  }
}
