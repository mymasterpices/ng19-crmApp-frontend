import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { catchError, from, switchMap, throwError } from 'rxjs';

/** Bigger files (videos) are not copied, so the phone does not run out of memory */
const COPY_LIMIT = 30 * 1024 * 1024;

/**
 * iPhone / iPad / Safari 26.5 and later can send an EMPTY request when a form has
 * a file in it (https://bugs.webkit.org/show_bug.cgi?id=319985). The server then
 * answers "Unexpected end of form".
 * Reading the file into memory before sending avoids it. This covers every upload
 * in the app, so the pages need no change.
 */
export const uploadInterceptor: HttpInterceptorFn = (req, next) => {
  if (!(req.body instanceof FormData)) return next(req);

  return from(copyForm(req.body)).pipe(
    catchError(() =>
      throwError(
        () =>
          new HttpErrorResponse({
            url: req.url,
            status: 0,
            error: {
              message: 'The file could not be read. Please choose it again.',
            },
          }),
      ),
    ),
    switchMap((body) => next(req.clone({ body }))),
  );
};

async function copyForm(form: FormData): Promise<FormData> {
  const fields: [string, FormDataEntryValue][] = [];
  form.forEach((value, name) => fields.push([name, value]));

  const copy = new FormData();
  for (const [name, value] of fields) {
    if (value instanceof File) {
      const data =
        value.size <= COPY_LIMIT
          ? await value.arrayBuffer()
          : value.slice(0, value.size, value.type);
      copy.append(name, new File([data], value.name, { type: value.type }));
    } else {
      copy.append(name, value);
    }
  }
  return copy;
}
