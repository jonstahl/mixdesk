package Plugins::Relisten::Settings;

# The plugin's page under Settings -> Manage Plugins -> Relisten. One option,
# the audio format to stream; Plugin.pm reads it each time a track list is built.

use strict;
use base qw(Slim::Web::Settings);

use Slim::Utils::Prefs;

my $prefs = preferences('plugin.relisten');

sub name {
	return Slim::Web::HTTP::CSRF->protectName('PLUGIN_RELISTEN');
}

sub page {
	return Slim::Web::HTTP::CSRF->protectURI('plugins/Relisten/settings/basic.html');
}

sub prefs {
	return ($prefs, 'format');
}

1;
