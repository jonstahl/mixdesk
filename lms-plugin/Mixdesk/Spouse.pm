package Plugins::Mixdesk::Spouse;

# Database side of spouse mode: which tracks are by the chosen artists, and
# the artists' names behind ids. Artists are kept by name, since contributor
# ids change when the library is rescanned from scratch. Everything takes a
# DBI handle so it can be tested without a server.

use strict;

# Contributor roles that make a track "by" an artist: ARTIST, ALBUMARTIST and
# TRACKARTIST. Composers and the like don't.
my $ROLES = '1,5,6';
my $CHUNK = 200;

sub _marks {
	return join ',', ('?') x scalar @_;
}

# The urls among $urls (strings) that are by any of the artists named in $names.
sub hidden {
	my ($dbh, $names, $urls) = @_;
	my %hidden;
	return \%hidden unless @$names && @$urls;

	my $in_names = _marks(@$names);
	my @urls = @$urls;
	while (my @chunk = splice @urls, 0, $CHUNK) {
		my $rows = $dbh->selectcol_arrayref(
			"SELECT DISTINCT tracks.url FROM tracks
			 JOIN contributor_track ON contributor_track.track = tracks.id
			 JOIN contributors ON contributors.id = contributor_track.contributor
			 WHERE contributor_track.role IN ($ROLES)
			   AND contributors.name IN ($in_names)
			   AND tracks.url IN (" . _marks(@chunk) . ")",
			undef, @$names, @chunk,
		);
		$hidden{$_} = 1 for @$rows;
	}
	return \%hidden;
}

# Names for contributor ids, in the order given; ids that no longer exist are dropped.
sub names {
	my ($dbh, $ids) = @_;
	return [] unless @$ids;
	my %name = map { $_->[0] => $_->[1] } @{
		$dbh->selectall_arrayref('SELECT id, name FROM contributors WHERE id IN (' . _marks(@$ids) . ')', undef, @$ids)
	};
	return [ map { $name{$_} } grep { defined $name{$_} } @$ids ];
}

# Current {id, name} for each name; names no longer in the library are dropped.
sub artists {
	my ($dbh, $names) = @_;
	my @found;
	for my $name (@$names) {
		my ($id) = $dbh->selectrow_array('SELECT id FROM contributors WHERE name = ? ORDER BY id LIMIT 1', undef, $name);
		push @found, { id => $id, name => $name } if defined $id;
	}
	return \@found;
}

1;
