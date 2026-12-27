import { Cuevana3Adapter } from './cuevanas3.js';

/**
 * LaMovie (lamovie.org) runs the same WordPress React theme + /wp-api/v1
 * fastApi contract as Cuevana 3 (movies, tvshows, animes). Playback returns
 * direct Vimeos/VideoApp embed URLs instead of Cuevana's player.php wrapper;
 * the shared resolver chain handles both.
 */
export class LamovieAdapter extends Cuevana3Adapter {}
