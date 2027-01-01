# FAQ

## Do I need a server or Cloudflare at all?

No. The panel on your computer and the Telegram bot work without both. Only the **mini app**, the control page on your phone, needs a way to your computer: a free Cloudflare tunnel or [your own server](own-server.md).

## My server already uses the ports 80 and 443

Start only the relay on another local port and let your web server pass the hostname on. Ready settings for Caddy, nginx and OpenResty: [The server already has a web server](own-server.md#the-server-already-has-a-web-server).

## My server is at home, behind a router

`curl -4 https://ifconfig.co/port/443` on the server shows whether it can be reached from the internet. If not, forward the ports 80 and 443 in your router, or [let a tunnel lead to the relay](own-server.md#the-server-is-at-home-or-cannot-be-reached-from-the-internet).

## My domain is at Cloudflare: grey or orange cloud?

Grey (**DNS only**). Then only your own server is between your phone and your computer. Connections through Cloudflare work too, but then Cloudflare can read them.

## The panel says my hostname does not answer, and names an address I don't know

The DNS record is probably missing. Some internet providers answer with an address of their own instead of "not found". Ask another DNS server: `dig @1.1.1.1 +short panel.example.com`. If it prints nothing, add a record of type A with the address of your server.

## No valid certificate

Wait a minute after the first start. Then check that the DNS record points to your server and that port 80 is open. `docker compose logs https` shows the reason.

## Docker is installed, but does not work

`docker: command not found` over ssh on a Mac: `export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"`. Commands that hang and never answer: quit Docker Desktop and open it again.

## How do I remove my own server again?

`docker compose down --volumes --rmi all` in the folder `a2a-relay`, then delete the folder and the DNS record. In the panel switch the mini app off or back to Cloudflare.

More messages and what to do: [Your own server](own-server.md#when-something-does-not-work).
