// Written the way NSwag generates an Angular client.
import { Injectable, Inject, Optional, InjectionToken } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';

export const API_BASE_URL = new InjectionToken<string>('API_BASE_URL');

@Injectable({ providedIn: 'root' })
export class InvoicesClient {
    private http: HttpClient;
    private baseUrl: string;

    constructor(@Inject(HttpClient) http: HttpClient, @Optional() @Inject(API_BASE_URL) baseUrl?: string) {
        this.http = http;
        this.baseUrl = baseUrl ?? "";
    }

    getInvoice(id: number) {
        let url_ = this.baseUrl + "/api/Invoices/{id}";
        if (id === undefined || id === null)
            throw new Error("The parameter 'id' must be defined.");
        url_ = url_.replace("{id}", encodeURIComponent("" + id));
        url_ = url_.replace(/[?&]$/, "");

        let options_: any = { observe: "response", responseType: "blob", headers: new HttpHeaders({ "Accept": "application/json" }) };
        return this.http.request("get", url_, options_);
    }

    search(term: string | undefined) {
        let url_ = this.baseUrl + "/api/Invoices?";
        if (term !== undefined && term !== null)
            url_ += "Term=" + encodeURIComponent("" + term) + "&";
        url_ = url_.replace(/[?&]$/, "");
        let options_: any = { observe: "response", responseType: "blob" };
        return this.http.request("get", url_, options_);
    }
}
