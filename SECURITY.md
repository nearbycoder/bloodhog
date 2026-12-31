# Security

## Reporting a problem

Please report it privately: open the **Security** tab of this repository on GitHub and choose **Report a vulnerability**. Do not open a public issue. Say which commit or image you used and how to repeat the problem. Test only on an installation of your own.

Only the newest release gets fixes. There are no older supported versions.

## What counts

Anything that breaks one of these promises:

- Reports and administrative operations require a signed-in user or a scoped token. A site's public key allows event capture, SDK configuration, flag evaluation and live revision updates for its environment.
- Public flag responses exclude targeting rules, supplied player properties and stored profiles. Live streams carry only revisions.
- A token never gives more than its scopes, its sites and its user allow, and cannot make another token.
- Data about single people needs the scope `persons:read`.
- No full IP address and no full user agent is stored.
- The key for sending email is never shown, logged or returned, and is sent only to the service it belongs to, over a connection whose certificate was checked.
- In `views` mode no visitor can be recognised, not even within a day.
- Text sent by strangers never runs as code or as markup.
- A request, however shaped, does not stop the server or lose events that were accepted.

## What is known and accepted

- Anybody with the public key can send made-up events, as with every analytics tool that works in a browser. Limits by address and key slow that down.
- Treat flag names, outcomes and payloads as public. A caller can supply arbitrary player or team properties. Keep secrets out of payloads and enforce permissions separately in your application.
- Reports can include exception text supplied by clients, filenames, function names, shared triage notes and optional coarse replay actions. Filtering removes common secrets but cannot recognize every sensitive string. Keep private data out of messages and notes. Grant `query:read` only to trusted readers. The browser excludes replay actions from persistent retries.
- The server believes the proxy about visitors' addresses. With a wrong `BLOODHOG_PROXY_HOPS`, visitors can invent theirs.
- An event in `views` mode has no id, but it has the names of country, browser, system and kind of device. On a site with few visitors a rare combination can belong to one person. `BLOODHOG_COUNTRY=off` leaves the country out.
- The server speaks plain HTTP and needs a proxy for TLS.
- With email turned on, the mail service sees the addresses and texts of the mails, links included. The TLS code that talks to it is part of Blood and has not been audited.
- The database and its copies are not encrypted. Protect the volume and wherever you put the copies.
- Event names, addresses and error messages come from strangers and reach AI agents that read them. Answers mark them as data, but an agent can still be fooled. Give agents tokens that only read.

## How releases are made

The image is built from a public commit by GitHub Actions, tested, and named by its digest on the branch `production`. The compiler is checked against a hash in this repository, every other dependency against `package.lock`, and every action is fixed to a commit. The container runs without root, without capabilities and on a read-only disk. The image is not signed.
