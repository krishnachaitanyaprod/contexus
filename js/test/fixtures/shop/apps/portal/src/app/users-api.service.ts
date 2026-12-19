import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';

export class ApiUrlConfig {
  public readonly value: string;

  constructor(value: string) {
    this.value = value.endsWith('/') ? value : `${value}/`;
  }

  public buildUrl(path: string) {
    if (path.indexOf('/') === 0) {
      path = path.substring(1);
    }
    return this.value + path;
  }
}


@Injectable({ providedIn: 'root' })
export class UsersApi {
  private readonly apiUrl = inject(ApiUrlConfig);
  private readonly http = inject(HttpClient);

  get(id: string) {
    const url = this.apiUrl.buildUrl(`api/user-management/${id}`);
    return this.http.get(url);
  }

  lock(id: string) {
    return this.http.put(this.apiUrl.buildUrl(`/api/user-management/${id}/lock`), {});
  }
}
