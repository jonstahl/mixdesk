package Plugins::Relisten::Plugin;

# Browses and plays live recordings through the Relisten API
# (https://api.relisten.net/api/v2), which sits in front of the Live Music
# Archive, Phish.in and others. Audio streams straight from the upstream host
# (mostly archive.org), so the API is only used to find things.
#
# The "format" pref (flac16, flac24 or mp3) is the order of preference.
# flac16 (the default) ranks 16-bit FLAC, then 24-bit FLAC, then MP3; flac24
# swaps the first two; mp3 ignores FLAC. Bit depth belongs to a source
# (flac_type), so the pref orders a show's sources, and a source plays its
# FLAC when it has one. Sources with no FLAC (many older ones) play their MP3.
#
# Favorite artists (a plugin pref, shared by every player) are listed first
# in the root menu; an artist's own menu has the add/remove entry.
#
# Menu tree: artist -> year -> show -> tracks. A show opens on the tracks of
# its best source (see bestFirst), with "Other recordings" first if it has
# more, listing every source. Playing or adding a show, a source or a list
# of tracks queues all the tracks under it. Shows and sources are "playlist"
# items, which is what gives their rows their own Play and Add buttons.

use strict;
use utf8;
use base qw(Slim::Plugin::OPMLBased);

use JSON::XS::VersionOneAndTwo;
use URI::Escape qw(uri_escape_utf8);

use Slim::Networking::SimpleAsyncHTTP;
use Slim::Utils::Log;
use Slim::Utils::Prefs;
use Slim::Utils::Strings qw(cstring);

my $API = 'https://api.relisten.net/api/v2';

my $prefs = preferences('plugin.relisten');

my $log = Slim::Utils::Log->addLogCategory({
	category     => 'plugin.relisten',
	defaultLevel => 'WARN',
	description  => 'PLUGIN_RELISTEN',
});

sub initPlugin {
	my $class = shift;

	$prefs->init({ format => 'flac16', favorites => [] });

	require Plugins::Relisten::Settings;
	Plugins::Relisten::Settings->new;

	$class->SUPER::initPlugin(
		feed   => \&handleFeed,
		tag    => 'relisten',
		menu   => 'apps',
		is_app => 1,
		weight => 10,
	);
}

sub getDisplayName { 'PLUGIN_RELISTEN' }

sub handleFeed {
	my ($client, $cb, $args) = @_;

	$cb->({
		items => [
			(map { artistLink($_) } favorites()),
			{ name => cstring($client, 'PLUGIN_RELISTEN_FEATURED'),    type => 'link', url => \&artistList, passthrough => [{ featured => 1 }] },
			{ name => cstring($client, 'PLUGIN_RELISTEN_ALL_ARTISTS'), type => 'link', url => \&artistList, passthrough => [{}] },
			{ name => cstring($client, 'PLUGIN_RELISTEN_TODAY'),       type => 'link', url => \&todayArtists },
			{ name => cstring($client, 'PLUGIN_RELISTEN_SEARCH'),      type => 'search', url => \&search },
		],
	});
}

# Favorite artists, kept as {slug, name} so the root menu needs no API call.
sub favorites {
	return sort { lc($a->{name}) cmp lc($b->{name}) } @{ $prefs->get('favorites') || [] };
}

sub isFavorite {
	my $slug = shift;
	return scalar grep { $_->{slug} eq $slug } favorites();
}

sub artistLink {
	my ($a) = @_;

	return {
		name => $a->{name},
		type => 'link',
		url  => \&artistMenu,
		passthrough => [{ slug => $a->{slug}, name => $a->{name} }],
	};
}

sub toggleFavorite {
	my ($client, $cb, $args, $pt) = @_;

	my $slug = $pt->{slug};
	my @list = favorites();
	my $was  = isFavorite($slug);

	@list = $was ? grep { $_->{slug} ne $slug } @list : (@list, { slug => $slug, name => $pt->{name} });
	$prefs->set('favorites', \@list);

	$cb->({
		nextWindow => 'refresh',
		items => [{
			name => sprintf(cstring($client, $was ? 'PLUGIN_RELISTEN_UNFAVORITED' : 'PLUGIN_RELISTEN_FAVORITED'), $pt->{name}),
			type => 'text',
			showBriefly => 1,
		}],
	});
}

# One GET against the API; $cb gets the decoded JSON, or undef after logging.
# The API sends cache headers, so SimpleAsyncHTTP's cache handles repeat views.
sub api {
	my ($path, $cb) = @_;

	Slim::Networking::SimpleAsyncHTTP->new(
		sub {
			my $http = shift;
			my $data = eval { from_json($http->content) };
			$log->error("Bad JSON from $path: $@") if $@;
			$cb->($data);
		},
		sub {
			$log->error("Request failed for $path: " . ($_[1] || 'unknown'));
			$cb->();
		},
		{ timeout => 30, cache => 1, expires => 3600 },
	)->get("$API$path");
}

sub failed {
	my ($client, $cb) = @_;
	$cb->({ items => [{ name => cstring($client, 'PLUGIN_RELISTEN_ERROR'), type => 'text' }] });
}

sub empty {
	my ($client, $cb) = @_;
	$cb->({ items => [{ name => cstring($client, 'PLUGIN_RELISTEN_NO_RESULTS'), type => 'text' }] });
}

sub clock {
	my $secs = int(shift || 0);
	my ($h, $m, $s) = (int($secs / 3600), int($secs % 3600 / 60), $secs % 60);
	return $h ? sprintf('%d:%02d:%02d', $h, $m, $s) : sprintf('%d:%02d', $m, $s);
}

sub rating {
	my $r = shift;
	return $r ? sprintf('%.1f', $r) : '';
}

sub joined { join(' · ', grep { defined && length } @_) }

# Notes and setlists can run to paragraphs; keep one readable line.
sub brief {
	my ($text, $max) = (shift, 90);
	return '' unless defined $text;
	$text =~ s/\s+/ /g;
	return length($text) > $max ? substr($text, 0, $max - 1) . '…' : $text;
}

# --- artists ---

# Every artist, sorted. The list is ~230 entries, so filtering happens here.
sub artists {
	my ($cb) = @_;

	api('/artists', sub {
		my $all = shift;
		$cb->($all ? [ sort { lc($a->{sort_name} || $a->{name}) cmp lc($b->{sort_name} || $b->{name}) } @$all ] : undef);
	});
}

sub artistItem {
	my ($a) = @_;

	return {
		name  => $a->{name},
		line2 => joined($a->{show_count} ? "$a->{show_count} shows" : (), $a->{source_count} ? "$a->{source_count} recordings" : ()),
		type  => 'link',
		url   => \&artistMenu,
		passthrough => [{ slug => $a->{slug}, name => $a->{name} }],
	};
}

sub artistList {
	my ($client, $cb, $args, $pt) = @_;

	artists(sub {
		my $all = shift or return failed($client, $cb);
		my @list = $pt->{featured} ? grep { $_->{featured} } @$all : @$all;
		$cb->({ items => [ map { artistItem($_) } @list ] });
	});
}

sub artistMenu {
	my ($client, $cb, $args, $pt) = @_;

	my $slug = $pt->{slug};

	my $who = { slug => $slug, name => $pt->{name} };

	$cb->({
		items => [
			{
				name => cstring($client, isFavorite($slug) ? 'PLUGIN_RELISTEN_UNFAVORITE' : 'PLUGIN_RELISTEN_FAVORITE'),
				type => 'link',
				url  => \&toggleFavorite,
				passthrough => [$who],
			},
			{ name => cstring($client, 'PLUGIN_RELISTEN_BY_YEAR'), type => 'link', url => \&years,    passthrough => [$pt] },
			{ name => cstring($client, 'PLUGIN_RELISTEN_TOP'),     type => 'link', url => \&showList, passthrough => [{ %$pt, path => "/artists/$slug/shows/top" }] },
			{ name => cstring($client, 'PLUGIN_RELISTEN_TODAY'),   type => 'link', url => \&showList, passthrough => [{ %$pt, path => "/artists/$slug/shows/today" }] },
		],
	});
}

sub years {
	my ($client, $cb, $args, $pt) = @_;

	api("/artists/$pt->{slug}/years", sub {
		my $years = shift or return failed($client, $cb);

		$cb->({
			items => [
				map {
					{
						name  => $_->{year},
						line2 => joined("$_->{show_count} shows", rating($_->{avg_rating}) && rating($_->{avg_rating}) . ' avg'),
						type  => 'link',
						url   => \&showList,
						passthrough => [{ %$pt, path => "/artists/$pt->{slug}/years/$_->{year}" }],
					}
				} sort { $a->{year} cmp $b->{year} } @$years
			],
		});
	});
}

# --- shows ---

sub showItem {
	my ($show, $pt) = @_;

	my $venue = $show->{venue} || {};
	my $where = joined($venue->{name}, $venue->{location});

	return {
		name  => joined($show->{display_date}, $where),
		line2 => joined(
			$show->{has_soundboard_source} ? 'SBD' : (),
			$show->{source_count} > 1 ? "$show->{source_count} sources" : (),
			rating($show->{avg_rating}) && rating($show->{avg_rating}) . ' avg',
		),
		type  => 'playlist',
		url   => \&showDetail,
		passthrough => [{ slug => $pt->{slug}, name => $pt->{name}, date => $show->{display_date} }],
	};
}

# $pt->{path} is a call that returns shows, either bare or under {shows}.
sub showList {
	my ($client, $cb, $args, $pt) = @_;

	api($pt->{path}, sub {
		my $data = shift or return failed($client, $cb);
		my $shows = ref $data eq 'HASH' ? $data->{shows} : $data;

		return empty($client, $cb) unless $shows && @$shows;

		$cb->({
			items => [
				map { showItem($_, $pt) }
				sort { $a->{display_date} cmp $b->{display_date} } @$shows
			],
		});
	});
}

# What a source plays under the format pref: 'flac24', 'flac16' or 'mp3'.
sub playFormat {
	my $src  = shift;
	my $pref = $prefs->get('format') || '';
	my $type = $src->{flac_type} || '';

	return 'mp3' if $pref eq 'mp3';
	return 'flac24' if $type eq 'Flac24Bit';
	return 'flac16' if $type eq 'Flac16Bit';
	return 'mp3';
}

# 0 is most wanted. With the mp3 pref every source ranks the same.
sub formatRank {
	my $src  = shift;
	my $pref = $prefs->get('format') || '';
	my $fmt  = playFormat($src);

	return 0 if $pref eq 'mp3';
	return { $pref eq 'flac24' ? (flac24 => 0, flac16 => 1) : (flac16 => 0, flac24 => 1) }->{$fmt} // 2;
}

# Sources ordered best first: preferred format, then soundboards, then the
# weighted rating.
sub bestFirst {
	my @sources = @_;

	return sort {
		formatRank($a) <=> formatRank($b)
			|| ($b->{is_soundboard} ? 1 : 0) <=> ($a->{is_soundboard} ? 1 : 0)
			|| ($b->{avg_rating_weighted} || 0) <=> ($a->{avg_rating_weighted} || 0)
	} @sources;
}

sub sourceItem {
	my ($src, $pt) = @_;

	my $format = { flac24 => 'FLAC 24', flac16 => 'FLAC 16', mp3 => 'MP3' }->{ playFormat($src) };

	return {
		name  => joined(
			$src->{is_soundboard} ? 'SBD' : 'AUD',
			rating($src->{avg_rating}) && rating($src->{avg_rating}) . ($src->{review_count} ? " ($src->{review_count})" : ''),
			clock($src->{duration}),
			$format,
		),
		line2 => brief($src->{source} || $src->{upstream_identifier}),
		type  => 'playlist',
		url   => \&tracks,
		passthrough => [{ %$pt, source => $src }],
	};
}

sub showDetail {
	my ($client, $cb, $args, $pt) = @_;

	api("/artists/$pt->{slug}/shows/$pt->{date}", sub {
		my $show = shift or return failed($client, $cb);
		my @sources = bestFirst(@{ $show->{sources} || [] });

		return empty($client, $cb) unless @sources;

		# One source: go straight to its tracks.
		return tracks($client, $cb, $args, { %$pt, source => $sources[0] }) if @sources == 1;

		# Several: open on the best one's tracks, so playing or adding the show
		# queues a whole recording. The first entry leads to the rest.
		my $sourceList = { %$pt, sources => \@sources };

		tracks($client, sub {
			my $list = shift;

			# No playable tracks in the best source: just show the sources.
			return sourceList($client, $cb, $args, $sourceList)
				unless $list->{items} && ($list->{items}[0]{type} || '') eq 'audio';

			unshift @{ $list->{items} }, {
				name => sprintf(cstring($client, 'PLUGIN_RELISTEN_OTHER_SOURCES'), scalar(@sources) - 1),
				type => 'link',
				url  => \&sourceList,
				passthrough => [$sourceList],
			};
			$cb->($list);
		}, $args, { %$pt, source => $sources[0] });
	});
}

sub sourceList {
	my ($client, $cb, $args, $pt) = @_;

	$cb->({ items => [ map { sourceItem($_, $pt) } @{ $pt->{sources} } ] });
}

# --- tracks ---

sub tracks {
	my ($client, $cb, $args, $pt) = @_;

	my $src    = $pt->{source};
	my $artist = $pt->{name};
	my $album  = joined($src->{display_date}, ($src->{venue} || {})->{name});
	my $flac   = playFormat($src) ne 'mp3';

	my @items;
	for my $set (@{ $src->{sets} || [] }) {
		for my $t (sort { $a->{track_position} <=> $b->{track_position} } @{ $set->{tracks} || [] }) {
			my $url = ($flac && $t->{flac_url}) || $t->{mp3_url} or next;

			push @items, {
				name     => $t->{title},
				line2    => joined($set->{name}, clock($t->{duration})),
				type     => 'audio',
				url      => $url,
				play     => $url,
				on_select => 'play',
				duration => $t->{duration},
				artist   => $artist,
				album    => $album,
			};
		}
	}

	return empty($client, $cb) unless @items;
	$cb->({ items => \@items });
}

# --- today in history ---

sub todayArtists {
	my ($client, $cb) = @_;

	api('/shows/today', sub {
		my $shows = shift or return failed($client, $cb);

		my %by;
		push @{ $by{ $_->{artist}{slug} } }, $_ for grep { $_->{artist} } @$shows;

		return empty($client, $cb) unless %by;

		$cb->({
			items => [
				map {
					my $list = $by{$_};
					my $a    = $list->[0]{artist};
					{
						name  => $a->{name},
						line2 => scalar(@$list) . (@$list == 1 ? ' show' : ' shows'),
						type  => 'link',
						url   => \&showList,
						passthrough => [{ slug => $a->{slug}, name => $a->{name}, path => "/artists/$a->{slug}/shows/today" }],
					}
				} sort { lc($by{$a}[0]{artist}{name}) cmp lc($by{$b}[0]{artist}{name}) } keys %by
			],
		});
	});
}

# --- search ---

# Artists first, then shows whose setlist or notes match. Source hits are
# folded to one entry per show.
sub search {
	my ($client, $cb, $args) = @_;

	my $q = $args->{search};
	return empty($client, $cb) unless defined $q && length $q;

	artists(sub {
		my $all = shift or return failed($client, $cb);
		my %slug = map { $_->{uuid} => $_ } @$all;

		api('/search?q=' . uri_escape_utf8($q), sub {
			my $res = shift or return failed($client, $cb);

			my @items = map { artistItem($slug{ $_->{uuid} } || $_) } @{ $res->{Artists} || [] };

			my %seen;
			for my $src (@{ $res->{Sources} || [] }) {
				my $a = $slug{ $src->{artist_uuid} } or next;
				next if $seen{ $src->{artist_uuid} . $src->{display_date} }++;

				push @items, {
					name  => joined($a->{name}, $src->{display_date}),
					line2 => brief($src->{description}),
					type  => 'playlist',
					url   => \&showDetail,
					passthrough => [{ slug => $a->{slug}, name => $a->{name}, date => $src->{display_date} }],
				};
			}

			return empty($client, $cb) unless @items;
			$cb->({ items => \@items });
		});
	});
}

1;
