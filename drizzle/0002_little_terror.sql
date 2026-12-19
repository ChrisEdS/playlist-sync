ALTER TABLE "playlist_pairs" ALTER COLUMN "spotify_playlist_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "playlist_pairs" ALTER COLUMN "tidal_playlist_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "playlist_pairs" ADD COLUMN "pair_type" text DEFAULT 'spotify_tidal' NOT NULL;--> statement-breakpoint
ALTER TABLE "playlist_pairs" ADD COLUMN "spotify2_playlist_id" text;--> statement-breakpoint
ALTER TABLE "playlist_pairs" ADD COLUMN "spotify2_playlist_url" text;