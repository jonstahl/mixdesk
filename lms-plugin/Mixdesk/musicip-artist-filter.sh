#!/bin/sh

# Spouse mode and Fresh only, for Don't Stop The Music and every other MusicIP mix.
#
# Patches LMS's MusicIP plugin so getMix leaves out the artists chosen in
# Mixdesk's spouse mode, next to the plugin's genre filter. A second step then
# leaves out tracks Fresh only would hide (played more than the chosen number
# of times, from Mixdesk's prefs fresh and fresh_max) and tracks rated 1 star,
# using TrackStat's tables through Plugins::Mixdesk::Stats::unwanted. With
# Mixdesk or TrackStat absent that step does nothing. The artists live in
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

# Each step checks for its own marker, so a Plugin.pm patched by an earlier
# version of this script gets only the steps it lacks.
status=0

if [ ! -f "$file" ]; then
    echo "MusicMagic: $file not found"
    exit 1
elif ! grep -q '_trackHasExcludedGenre' "$file"; then
    echo "MusicMagic: WARNING Plugin.pm has no genre filter to extend, skipping"
    exit 1
fi

# Runs a Perl patch script ($1, file) on Plugin.pm, swapping the result in only
# if every anchor was found. $2 names the step, $3 is the marker it leaves.
apply() {
    if perl -0777 -p "$1" < "$file" > "$file.new"; then
        mv "$file.new" "$file"
    else
        rm -f "$file.new"
    fi
    rm -f "$1"

    if grep -q "$3" "$file"; then
        echo "MusicMagic: Plugin.pm $2 patched OK"
    else
        echo "MusicMagic: WARNING Plugin.pm $2 patch failed"
        status=1
    fi
}

if grep -q '_trackHasExcludedArtist' "$file"; then
    echo "MusicMagic: Plugin.pm spouse artists already patched"
else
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

apply "$script" "spouse artists" '_trackHasExcludedArtist'
fi

# --- Fresh only and 1-star -----------------------------------------------------

if grep -q '_trackIsUnwanted' "$file"; then
    echo "MusicMagic: Plugin.pm fresh filter already patched"
elif ! grep -q '_trackHasExcludedArtist' "$file"; then
    echo "MusicMagic: WARNING Plugin.pm has no spouse artists patch to extend, skipping fresh filter"
    status=1
else
echo "MusicMagic: Patching Plugin.pm for the fresh filter..."
script=$(mktemp)
cat > "$script" <<'PERL'
sub patch {
	my ($find, $new) = @_;
	my $i = index($_, $find);
	die "fresh filter: anchor not found: $find\n" if $i < 0;
	substr($_, $i, length $find) = $new;
}

patch(q~	my %seedPaths = map { $_ => 1 } @ids;
~, q~	my %seedPaths = map { $_ => 1 } @ids;

	# Fresh only and 1-star, from TrackStat's tables through the Mixdesk plugin. Both
	# have to be there; $freshMax stays undef while the switch is off (1-star still applies).
	my $freshDbh = eval {
		require Plugins::Mixdesk::Stats;
		my $dbh = Slim::Schema->dbh;
		Plugins::Mixdesk::Stats::available($dbh) ? $dbh : undef;
	};
	my $freshMax = $freshDbh && $spouse->get('fresh') ? $spouse->get('fresh_max') : undef;
	$freshMax = 2 if $freshDbh && $spouse->get('fresh') && !defined $freshMax;
~);

patch(q~my $canTopUp = (%genreFilterHash || %artistFilterHash) && $requestedSize~, q~my $canTopUp = (%genreFilterHash || %artistFilterHash || $freshDbh) && $requestedSize~);

patch(q~				next;
			}

			push @mix, $url;~, q~				next;
			}

			if ($freshDbh && !$seedPaths{$songs[$j]} && _trackIsUnwanted($freshDbh, $url, $freshMax)) {
				next;
			}

			push @mix, $url;~);

patch(q~sub musicmagic_moods {~, q~sub _trackIsUnwanted {
	my ($dbh, $url, $max) = @_;

	# A track TrackStat can't answer for is kept
	return eval { Plugins::Mixdesk::Stats::unwanted($dbh, $url, max => $max) } ? 1 : 0;
}

sub musicmagic_moods {~);
PERL
apply "$script" "fresh filter" '_trackIsUnwanted'
fi

# --- Seed pool for Don't Stop The Music ---------------------------------------

# This one is a different file: DSTM picks its seeds from the whole queue, so
# every refill's tracks seed the next one and the mix wanders. With the Mixdesk
# pref seed_pool set to N, only the first N queue tracks (the original mix, as
# long as the played ones aren't cleared) are eligible as seeds.
dstm=$(dirname "$PLUGIN_DIR")/DontStopTheMusic/Plugin.pm

if [ ! -f "$dstm" ]; then
    echo "DontStopTheMusic: $dstm not found, skipping seed pool"
    status=1
elif grep -q 'plugin.mixdesk.*seed_pool' "$dstm"; then
    echo "DontStopTheMusic: Plugin.pm seed pool already patched"
else
echo "DontStopTheMusic: Patching Plugin.pm for the seed pool..."
script=$(mktemp)
cat > "$script" <<'PERL'
my $find = q~		# pick five random tracks from the playlist
~;
my $i = index($_, $find);
die "seed pool: anchor not found\n" if $i < 0;
substr($_, $i, 0) = q~		# Mixdesk: only the first seed_pool tracks may seed a mix, so refills stay near it
		my $seedPool = Slim::Utils::Prefs::preferences('plugin.mixdesk')->get('seed_pool');
		splice(@$tracks, $seedPool) if $seedPool && scalar @$tracks > $seedPool;

~;
PERL
if perl -0777 -p "$script" < "$dstm" > "$dstm.new"; then
    mv "$dstm.new" "$dstm"
else
    rm -f "$dstm.new"
fi
rm -f "$script"

if grep -q 'plugin.mixdesk.*seed_pool' "$dstm"; then
    echo "DontStopTheMusic: Plugin.pm seed pool patched OK"
else
    echo "DontStopTheMusic: WARNING Plugin.pm seed pool patch failed"
    status=1
fi
fi

exit $status
