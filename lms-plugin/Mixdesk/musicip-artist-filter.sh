#!/bin/sh

# Spouse mode, for Don't Stop The Music and every other MusicIP mix.
#
# Patches LMS's MusicIP plugin so getMix leaves out the artists chosen in
# Mixdesk's spouse mode, next to the plugin's genre filter. The artists live in
# the Mixdesk plugin's prefs (plugin.mixdesk: spouse on/off, spouse_artists
# names), which is all the patch reads, so with Mixdesk absent the pref is empty
# and nothing changes. A mix's seed tracks are kept, and the genre filter's
# oversample-and-trim makes up the batch in one MusicIP call.
#
# Needs the genre-filter version of Plugin.pm (the patch extends it, and says so
# and stops if it isn't there). LMS has to be restarted to load the change; in
# Docker, call this from a script the image runs at container start, such as
# custom-init.sh, since the files under /lms are reset with the container.
#
# Usage: musicip-artist-filter.sh [path/to/Slim/Plugin/MusicMagic]
# Safe to run repeatedly: it checks before patching.

set -u

PLUGIN_DIR=${1:-/lms/Slim/Plugin/MusicMagic}
file=$PLUGIN_DIR/Plugin.pm

if [ ! -f "$file" ]; then
    echo "MusicMagic: $file not found"
    exit 1
elif grep -q '_trackHasExcludedArtist' "$file"; then
    echo "MusicMagic: Plugin.pm spouse artists already patched"
    exit 0
elif ! grep -q '_trackHasExcludedGenre' "$file"; then
    echo "MusicMagic: WARNING Plugin.pm has no genre filter to extend, skipping spouse artists"
    exit 1
fi

echo "MusicMagic: Patching Plugin.pm for spouse artists..."
script=$(mktemp)
cat > "$script" <<'PERL'
sub patch {
	my ($find, $new) = @_;
	my $i = index($_, $find);
	die "spouse artists: anchor not found: $find\n" if $i < 0;
	substr($_, $i, length $find) = $new;
}

patch(q~	my %genreFilterHash = map { lc($_) => 1 } @{ $genreFilter || [] };
~, q~	my %genreFilterHash = map { lc($_) => 1 } @{ $genreFilter || [] };

	# Spouse mode, from the Mixdesk plugin's prefs: artists to leave out while it's on
	my $spouse = preferences('plugin.mixdesk');
	my %artistFilterHash = $spouse->get('spouse') ? map { lc($_) => 1 } @{ $spouse->get('spouse_artists') || [] } : ();
	my %seedPaths = map { $_ => 1 } @ids;
~);

patch(q~my $canTopUp = %genreFilterHash && $requestedSize~, q~my $canTopUp = (%genreFilterHash || %artistFilterHash) && $requestedSize~);

patch(q~			if (%genreFilterHash && _trackHasExcludedGenre($url, \%genreFilterHash)) {
				next;
			}
~, q~			if (%genreFilterHash && _trackHasExcludedGenre($url, \%genreFilterHash)) {
				next;
			}

			if (%artistFilterHash && !$seedPaths{$songs[$j]} && _trackHasExcludedArtist($url, \%artistFilterHash)) {
				next;
			}
~);

patch(q~sub musicmagic_moods {~, q~sub _trackHasExcludedArtist {
	my ($url, $artistFilterHash) = @_;

	my $trackObj = Slim::Schema->objectForUrl($url);

	return 0 unless blessed($trackObj) && $trackObj->can('contributorsOfType');

	for my $artist ($trackObj->contributorsOfType(qw(ARTIST ALBUMARTIST TRACKARTIST))->all) {
		return 1 if $artistFilterHash->{lc $artist->name};
	}

	return 0;
}

sub musicmagic_moods {~);
PERL

# Written aside and swapped in only if every anchor was found
if perl -0777 -p "$script" < "$file" > "$file.new"; then
    mv "$file.new" "$file"
else
    rm -f "$file.new"
fi
rm -f "$script"

if grep -q '_trackHasExcludedArtist' "$file"; then
    echo "MusicMagic: Plugin.pm spouse artists patched OK"
else
    echo "MusicMagic: WARNING Plugin.pm spouse artists patch failed"
    exit 1
fi
